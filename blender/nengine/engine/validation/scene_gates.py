# SPDX-License-Identifier: MIT
# Translated from src/validation/scene_gates.js. Do not edit.
"""NEngine Scene Gates Runner (`auditScene`, `SCENE_GATES`)

One entry point that runs every applicable gate on a scene and states of every gate in the list
whether it is `clean`, `found`, `not needed` (with `why`), or `blind` (applied, could not look).
A blind gate always fails the report (`GATE_BLIND`).

Outcome buckets follow the 4-state reporting model of axe-core (`clean` / `found` / `blind` /
`not needed`); single-pass frame walkers follow the visitor hook shape (`watch(input) -> { frame,
report }`) used by ESLint so cloth-reading gates can share one dressed walk and bone-reading
gates run inside `restClothes()`.

Pure JS, browser-safe (no `node:*` imports).
"""
import math
from ..js import (Error, JsTypeError, Map, Obj, RangeError, Regex, Set, at, call, default, div, entries, every, fields,
    filter_with, fixed, freeze_data, from_end, from_entries, get, has_own, irange, iround, is_finite, is_number,
    is_object, join as js_join, keys, length, map_with, max_, max_pair, merge, min_pair, nil, now as js_now, number,
    omit, rem, replace, same, slice_of, some, split, take, text, truthy, undefined, values)
from ..core.camera import createProjector
from ..characters.arm_posture import auditArmPosture
from ..characters.clothing import assertClothesDraped, restClothes
from .appearance_audit import auditAppearances
from .audit_input import isStageShown, readAuditInput
from .body_gate import bodiesGate
from .collision_gates import auditCollisions, snapshotCollisionState
from .connection_audit import CONNECTION_TOLERANCE, auditConnections
from .footwear_audit import auditWornFootwear
from .hair_audit import auditHair
from .life_audit import auditLife
from .lighting_audit import LIGHTING_LIMITS, auditLighting
from .mirror_audit import auditMirrors
from .motion_continuity import auditHandFlips
from .motion_envelope import auditMotionEnvelope, createMotionEnvelopeProbe
from .paving_audit import auditGullies, auditKerbs, auditPaving
from .physical_borders import auditPhysicalBorders
from .physical_plausibility import auditPhysicalPlausibility
from .physics_audit import auditManifolds, auditSeekParity, auditTransforms
from .proof import withChecked
from .sight_crossing_audit import SIGHT_CROSSING_LIMITS, auditSightCrossings
from .sign_audit import auditSignsSeen
from .spatial_audit import auditFrameSpatial, auditSceneSpatial
from .streetscape_audit import auditStreetscape
from .support_transfers import supportTransferGate
from .strap_clearance import auditStrapClearance, watchStraps
from .surface_clearance import createSurfaceClearanceProbe
from .talk_audit import auditDarts, auditTalk, recordTalk

def now():
    return js_now() if not False else js_now()

def round(v, digits=undefined, *_):
    if digits is undefined:
        digits = 2
    return number(fixed(v, digits))
WILDCARD_RE = Regex("[*?]")
BLIND_CODES = Set(["NOTHING_CHECKED", "NOTHING_TESTED", "ZERO_MOTION_COVERAGE", "INCOMPLETE_RUN"])
MOTION_MIN_SAMPLES = 7

KNOWN_INPUT_KEYS = Set(["root", "scene", "figures", "camera", "width", "height", "view", "evalFrame", "evaluate",
    "start", "end", "frames", "fps", "loop", "still", "director", "talk", "life", "captions", "interactions",
    "supportTransfers", "surfacePairs", "bodyAccepts", "bodyStage", "pool", "watch", "ground"])
KNOWN_OPTION_KEYS = Set(["gates", "expect", "exceptions"])

# Explicit short-circuit defect codes that legitimately justify a specific count being 0
# (e.g. a mirror/sign facing away casts 0 rays and reports TURNED_AWAY).
ZERO_EXCUSED_BY_CODE = freeze_data(Obj(rays=Set(["TURNED_AWAY"])))

# ── Scene Tag & Figure Discovery ─────────────────────────────────────────────
def isWithinAny(obj, roots):
    p = obj
    while p:
        if roots.has(p):
            return True
        p = p.parent
    return False

def discoverFigures(root, *_):
    """Collects `userData.figure` objects under `root` (hidden or shown), refusing duplicate names."""
    seen = Set()
    out = Obj()
    def fn(o, *_):
        fig = get(o.userData, "figure")
        if not fig or not is_object(fig) or seen.has(fig):
            return
        seen.add(fig)
        key = fig.name if truthy(fig.name) else "figure"
        if has_own(out, key):
            raise RangeError(f"auditScene: two figures share the name \"{text(key)}\"")
        out[key] = fig
    root.traverse(fn)
    return out

def scanScene(root, activeFigures):
    """Scans the entire scene tree (hidden or not) once so every gate's `applies()` knows what the
    scene contains without skipping hidden branches.
    """
    tags = Obj(props=[], keyProps=0, surfaces=0, furniture=0, hardWalls=0, borders=0, enclosures=0, exclusionZones=0,
        corridors=0, doors=0, focals=0, heads=0, physicsBodies=0, lines=0, pavings=0, kerbs=0, gullies=0, signTexts=0,
        signFields=0, mountable=0, streetLines=0, patches=0, mirrors=0, emitters=0, solids=0, meshes=0, objects=0)

    figureRoots = Set([v for v in [f.root for f in activeFigures] if truthy(v)])
    figureByRoot = Map([[f.root, f.name] for f in activeFigures])
    figureNames = Set([f.name for f in activeFigures])
    bakedFigures = Set()

    def fn(o, *_):
        tags.objects += 1
        ud = o.userData
        if get(o, "isMesh"):
            tags.meshes += 1
            if not get(ud, "nxOpen"):
                tags.solids += 1
            if get(ud, "nxBaked") or get(ud, "nxBatched"):
                p = o
                while p:
                    if figureByRoot.has(p):
                        bakedFigures.add(figureByRoot.get(p))
                    p = p.parent
                if isinstance(ud.nxSourceOwners, list):
                    for owner in ud.nxSourceOwners:
                        p = owner
                        while p:
                            if figureByRoot.has(p):
                                bakedFigures.add(figureByRoot.get(p))
                            p = p.parent
                shells = get(get(o.geometry, "userData"), "nxShells")
                if isinstance(shells, list):
                    for sh in shells:
                        if isinstance(get(sh, "ancestorNames"), list):
                            for anc in sh.ancestorNames:
                                if figureNames.has(anc):
                                    bakedFigures.add(anc)
        if not ud:
            return
        nx = ud.nx
        if nx:
            if nx.prop:
                tags.props.append(Obj(obj=o, tag=nx.prop, underFigure=isWithinAny(o, figureRoots)))
                if nx.prop.key:
                    tags.keyProps += 1
            if truthy(nx.surfaces):
                tags.surfaces += length(nx.surfaces)
            if truthy(nx.furniture):
                tags.furniture += 1
            if truthy(nx.walls):
                for w in nx.walls:
                    if w.hard is not False:
                        tags.hardWalls += 1
            if truthy(nx.borders):
                tags.borders += length(nx.borders)
            if truthy(nx.enclosures):
                tags.enclosures += length(nx.enclosures)
            if truthy(nx.exclusionZones):
                tags.exclusionZones += length(nx.exclusionZones)
            if truthy(nx.corridors):
                tags.corridors += length(nx.corridors)
            if truthy(nx.doors):
                tags.doors += length(nx.doors)
            if nx.focal:
                tags.focals += 1
            if nx.head:
                tags.heads += 1
            if nx.physics or truthy(nx.anchors):
                tags.physicsBodies += 1
            if nx.sign:
                if nx.sign.text:
                    tags.signTexts += 1
                if not nil(nx.sign.fields) and length(nx.sign.fields):
                    tags.signFields += 1
                if nx.sign.mount in ("screwed", "bracket", "hung", "strung",):
                    tags.mountable += 1
            if nx.streetlamp and nx.streetlamp.mount in ("screwed", "bracket", "hung", "strung",):
                tags.mountable += 1
        if not nil(ud.nxLines) and length(ud.nxLines):
            tags.lines += length(ud.nxLines)
        if ud.nxPaving:
            tags.pavings += 1
        if ud.nxKerb:
            tags.kerbs += 1
        if ud.nxGully:
            tags.gullies += 1
        if ud.nxLine:
            tags.streetLines += 1
        if not nil(ud.nxPatches) and length(ud.nxPatches):
            tags.patches += length(ud.nxPatches)
        if ud.nxMirror:
            tags.mirrors += 1
        if isinstance(ud.emitters, list) and length(ud.emitters):
            tags.emitters += length(ud.emitters)
    root.traverse(fn)

    return Obj(tags=tags, bakedFigures=bakedFigures)

def meshHasVisibleMaterial(mesh):
    mats = mesh.material if isinstance(mesh.material, list) else [mesh.material]
    return any(m and m.visible is not False and not (m.transparent and default(m.opacity, 1) <= 0) for m in mats)

def hasAnyShownMesh(root):
    found = False
    def walk(o, *_):
        nonlocal found
        if found or not o.visible:
            return
        if get(o, "isMesh") and meshHasVisibleMaterial(o):
            found = True
            return
        for i in range(length(o.children)):
            walk(o.children[i])
    walk(root)
    return found

def hasSweepableStep(frames, fps):
    if len(frames) < 2:
        return False
    maxSpan = 0.1 * fps + 1e-9
    for i in range(1, len(frames)):
        if frames[i] - at(frames, i - 1) <= maxSpan:
            return True
    return False

def splitContiguousRuns(frames):
    if not len(frames):
        return []
    runs = []
    start = frames[0]
    prev = frames[0]
    for i in range(1, len(frames)):
        if at(frames, i) == prev + 1:
            prev = frames[i]
        else:
            runs.append([start, prev])
            start = prev = frames[i]
    runs.append([start, prev])
    return runs

def isContiguousUnit(frames):
    if len(frames) <= 1:
        return True
    for i in range(1, len(frames)):
        if at(frames, i) != at(frames, i - 1) + 1:
            return False
    return True

def spreadSamples(frames, maxCount):
    if len(frames) <= maxCount:
        return slice_of(frames)
    out = []
    last = len(frames) - 1
    for i in irange(maxCount):
        f = at(frames, math.floor(div(i * last, maxCount - 1)))
        if at(out, len(out) - 1) != f:
            out.append(f)
    return out

# ── Loop Wrapping Helper (for gates without native `loop`: motion, arms) ────
def rewriteWrappedMessage(message, start, n, fold):
    if not isinstance(message, str) or not message:
        return message
    upper = start + n
    wrapped = False
    def fn(m, aStr, bStr):
        nonlocal wrapped
        a = number(aStr)
        b = number(bStr)
        if a >= upper or b >= upper:
            wrapped = True
            return f"from frame {text(fold(a))} to {text(fold(b))}"
        return m
    out = replace(message, Regex("\\bfrom frame (\\d+) to (\\d+)\\b", "g"), fn)
    def fn_2(m, aStr):
        nonlocal wrapped
        a = number(aStr)
        if a >= upper:
            wrapped = True
            return f"at frame {text(fold(a))}"
        return m
    out = replace(out, Regex("\\bat frame (\\d+)\\b", "g"), fn_2)
    return f"{text(out)} (across loop join)" if wrapped and not Regex("loop join", "i").test(out) else out

def wrapLoopFindings(findings, start, n):
    # Drop sub-runs duplicated by the half-second wrap window before folding frames back into [start, start + n).
    kept = []
    for i in range(len(findings)):
        a = findings[i]
        aStart = default(a.startFrame if nil(a.frame) else a.frame, None)
        aEnd = default(a.endFrame if nil(a.until) else a.until, aStart)
        if not is_finite(aStart):
            kept.append(a)
            continue
        shadowed = False
        for j in range(len(findings)):
            if i == j:
                continue
            b = findings[j]
            if b.code != a.code or default(b.id, "") != default(a.id, "") or default(b.figure, "") != default(a.figure,
                    "") or default(b.side, "") != default(a.side, ""):
                continue
            bStart = default(b.startFrame if nil(b.frame) else b.frame, None)
            bEnd = default(b.endFrame if nil(b.until) else b.until, bStart)
            if not is_finite(bStart):
                continue
            for shift in [n, -n]:
                s0 = aStart + shift
                s1 = aEnd + shift
                if s0 >= number(bStart) and s1 <= bEnd:
                    sameLen = s1 - s0 == bEnd - bStart
                    if not sameLen or shift == -n:
                        shadowed = True
                        break
            if shadowed:
                break
        if not shadowed:
            kept.append(a)

    def fold(f, *_):
        return start + rem(rem(f - start, n) + n, n) if is_finite(f) else f
    seen = Set()
    out = []
    for raw in kept:
        copy = merge(raw)
        if is_finite(get(copy, "frame")):
            copy.frame = fold(get(copy, "frame"))
        if is_finite(get(copy, "until")):
            copy.until = fold(get(copy, "until"))
        if is_finite(get(copy, "startFrame")):
            copy.startFrame = fold(get(copy, "startFrame"))
        if is_finite(get(copy, "endFrame")):
            copy.endFrame = fold(get(copy, "endFrame"))
        if isinstance(get(copy, "message"), str):
            copy.message = rewriteWrappedMessage(get(copy, "message"), start, n, fold)
        key = f"{text(get(copy, "code"))}|{text(default(get(copy, "id"), ""))}|{text(default(get(copy, "figure"), ""))}|{text(default(get(copy, "side"), ""))}|{text(default(get(copy, "frame"), ""))}|{text(default(get(copy, "until"), ""))}"
        if seen.has(key):
            continue
        seen.add(key)
        out.append(copy)
    return out

# ── Finding Normalization & Human-Readable Messages ──────────────────────────
MOTION_UNITS = freeze_data(Obj(SPEED="m/s", ACCEL="m/s²", RATE="deg/s", JUMP="m/s²"))

def motionUnitOf(code):
    if Regex("SPEED$").test(code):
        return MOTION_UNITS.SPEED
    if Regex("(?:ARM|ELBOW|TRUNK|HEAD|FOREARM|FINGER|THUMB|PALM).*ACCEL$").test(code):
        return "deg/s²"
    if Regex("ACCEL$").test(code):
        return MOTION_UNITS.ACCEL
    if Regex("RATE$").test(code):
        return MOTION_UNITS.RATE
    if Regex("(?:ARM|HEAD|TRUNK).*JUMP$").test(code):
        return "deg/s²"
    if Regex("JUMP$").test(code):
        return MOTION_UNITS.JUMP
    return ""

def fmtNum(v, *_):
    if not is_number(v) or not is_finite(v):
        return text(v)
    abs_ = abs(v)
    if abs_ == 0:
        return "0"
    if abs_ >= 100:
        return fixed(v, 1)
    if abs_ >= 10:
        return fixed(v, 2)
    return replace(fixed(v, 3), Regex("\\.?0+$"), "")

FIX_ACTIONS = freeze_data(Obj(setLumens=lambda f=undefined, *_: is_finite(f.lumens)
    and f"set lumens to {text(fmtNum(f.lumens))} lm", setKelvin=lambda f=undefined,
    *_: is_finite(f.kelvin) and f"set colour temperature to {iround(f.kelvin)} K", setIntensity=lambda f=undefined,
    *_: is_finite(f.intensity) and f"set light intensity to {text(fmtNum(f.intensity))}",
    setModulation=lambda f=undefined, *_: is_finite(f.modulation)
    and f"lower flicker modulation to {text(fmtNum(f.modulation))}", setPosition=lambda f, *_: isinstance(f.position,
    list) and f"move to ({js_join([fmtNum(v) for v in f.position], ", ")})", shift=lambda f=undefined,
    *_: isinstance(f.delta, list) and f"shift by ({js_join([fmtNum(v) for v in f.delta], ", ")}) m", separate=lambda f,
    *_: isinstance(f.world, list) and f"separate by ({js_join([fmtNum(v) for v in f.world], ", ")}) m", moveTo=lambda f,
    *_: f"reposition {text(f.id if truthy(f.id) else "object")} cleanly onto its support",
    reposition=lambda f=undefined,
    *_: f"reposition {text(f.id if truthy(f.id) else "object")} cleanly onto its support",
    placeOnSurface=lambda f=undefined,
    *_: f"reposition {text(f.id if truthy(f.id) else "object")} cleanly onto its support",
    move_frame=lambda *_: "move the anchor frame onto the object surface", clearCorridor=lambda f=undefined,
    *_: is_finite(f.by) and f"move {text(f.id if truthy(f.id) else "blocker")} clear by {text(fmtNum(f.by))} m",
    clearSwing=lambda f=undefined, *_: is_finite(f.by)
    and f"move {text(f.id if truthy(f.id) else "blocker")} clear by {text(fmtNum(f.by))} m",
    pinTransform=lambda f=undefined, *_: f"keep {text(f.id if truthy(f.id) else "object")} stationary while resting"))

def formatSuggestedFix(fix):
    if not fix:
        return ""
    if isinstance(fix, str):
        return fix.strip()
    if not is_object(fix):
        return ""
    if isinstance(get(fix, "hint"), str) and get(fix, "hint").strip():
        return get(fix, "hint").strip()
    if isinstance(get(fix, "use"), str) and get(fix, "use").strip():
        return f"use {get(fix, "use").strip()}"
    action = get(fix, "action")
    if not action:
        return ""
    mapped = call(FIX_ACTIONS[action], fix)
    return mapped or replace(replace(action, Regex("([a-z])([A-Z])", "g"), "$1 $2"), Regex("_", "g"), " ").lower()

ADVICE_BY_GATE = freeze_data(Obj(motion="smooth the pose curve or extend the move duration",
    hands="blend hand grip and wrist orientation smoothly across frames",
    arms="lower the elbow or reduce upper-arm swing (or add a named gateException if intentional)",
    talk="add listener reaction or adjust speaker gesture timing",
    life="keep subtle idle breath/shift motion active across the span",
    appearances="move, fade, or hide parts only outside camera view or behind cover",
    crossings="separate the overlapping limbs in camera view or shorten the pass under 0.25 s",
    hair="keep hair and beard clear of head, collar, hat, and hands",
    footwear="seat the shoe sole flush on the ground and inside the trouser hem",
    spatial="place the object inside the support surface margin (or use placePropSafely)",
    borders="pull the object clear of the wall or border plane",
    plausibility="adjust dimensions, mass, or stability to stay within physical limits",
    frame="clear the sightline to the focal target or keep the caption strip clear",
    collisions="separate the colliding prop and furniture solids",
    solids="close open boundary edges or flip inverted triangle winding",
    transforms="fix the non-finite transform or degenerate scale on the object",
    connections="attach both line ends to their fixings within 1.5 mm",
    paving="keep stone scale, repair cause, slope, and era within paving limits",
    kerbs="close missing kerbstone gaps or fix kerb height over the road",
    gullies="seat the grate flush with its paving opening and slot limit",
    streetscape="mount the sign fixing against a solid wall with legible contrast",
    lighting="keep emitter flux, colour temperature, and flicker within source range",
    signs="keep the sign lettering uncovered in camera view",
    mirrors="clear the line of sight into and out of the mirror glass",
    purity="make world.update(frame) depend only on the requested frame, never previous calls"))

def defaultAdvice(gateName, code):
    return at(ADVICE_BY_GATE, gateName) or ("ensure the gate checks at least one item and reports valid counts"
        if code == "GATE_BLIND" else "")

def resolveFindingId(raw, gateName):
    if isinstance(get(raw, "id"), str) and truthy(get(raw, "id")):
        return get(raw, "id")
    if isinstance(get(raw, "ids"), list) and length(get(raw, "ids")):
        return js_join(get(raw, "ids"), ", ")
    if get(raw, "figure"):
        return f"{text(get(raw, "figure"))}.{text(get(raw, "side"))}" if get(raw, "side") else text(get(raw, "figure"))
    if get(raw, "who"):
        return f"{text(get(raw, "who"))}.{text(get(raw, "limb"))}" if get(raw, "limb") else text(get(raw, "who"))
    if truthy(get(raw, "name")):
        return f"{text(get(raw, "name"))}.{text(get(raw, "part"))}" if get(raw, "part") else text(get(raw, "name"))
    if isinstance(get(raw, "part"), str) and get(raw, "part"):
        return get(raw, "part")
    if isinstance(get(raw, "mesh"), str) and get(raw, "mesh"):
        return get(raw, "mesh")
    if isinstance(get(raw, "object"), str) and get(raw, "object"):
        return get(raw, "object")
    return gateName

MEASURED_KEYS = ["measured", "value", "depth", "gap", "lumens", "kelvin", "frequency", "correlation", "lux", "chroma",
    "lightness", "distance", "renderedLumens", "redraws", "share", "step"]
REQUIRED_KEYS = ["required", "limit", "range", "bound", "expected", "band", "minDistance", "declaredLumens"]
DEFAULT_REQUIRED_BY_CODE = freeze_data(Obj(FLICKER_DECOUPLED=LIGHTING_LIMITS.coupling, SHADOW_CACHE_UNSTABLE=0,
    SIGHT_CROSSING=SIGHT_CROSSING_LIMITS.seconds.value, LINE_END_LOOSE=CONNECTION_TOLERANCE,
    FIXING_UNSUPPORTED=CONNECTION_TOLERANCE, HUNG_LOOSE=CONNECTION_TOLERANCE))

def extractMeasuredAndRequired(raw, code):
    measured = raw.seconds if code == "SIGHT_CROSSING" and is_finite(raw.seconds) else None
    if measured is None:
        for k in MEASURED_KEYS:
            if at(raw, k) is not undefined:
                measured = raw[k]
                break

    required = None
    for k in REQUIRED_KEYS:
        if at(raw, k) is not undefined:
            required = raw[k]
            break
    if required is None and has_own(DEFAULT_REQUIRED_BY_CODE, code):
        required = DEFAULT_REQUIRED_BY_CODE[code]
    return Obj(measured=measured, required=required)

def normalizeFindings(gateName, report, fps):
    if not report or not is_object(report):
        return []
    rawList = [*report.violations] if isinstance(report.violations,
        list) else [*report.faults] if isinstance(report.faults, list) else []

    if not isinstance(report.violations, list):
        for o in default(report.open, []):
            rawList.append(Obj(code="OPEN_MANIFOLD", id=o.mesh or "mesh", measured=o.boundary or o.nonManifold or 1,
                required=0,
                message=f"{text(o.mesh or "mesh")} is not closed (boundary {text(default(o.boundary, 0))}, non-manifold {text(default(o.nonManifold, 0))}; limit 0)"))
        for o in default(report.inverted, []):
            rawList.append(Obj(code="INVERTED_MANIFOLD", id=o.mesh or "mesh",
                message=f"{text(o.mesh or "mesh")} is turned inside out"))
        for o in default(report.invalid, []):
            code = "NON_FINITE_VERTEX" if o.reason == "non-finite vertex" else "DEGENERATE_SCALE" if o.reason == "degenerate scale" else "NON_FINITE_MATRIX"
            rawList.append(Obj(code=code, id=o.object or "object",
                message=f"{text(o.object or "object")}: {text(o.reason or "invalid transform")}"))
        for m in default(report.mismatches, []):
            rawList.append(Obj(code="SEEK_DIFFERS", id=f"{text(m.order)}@{text(m.frame)}", frame=m.frame, until=m.frame,
                message=f"frame {text(m.frame)} differs in {text(m.order)} order (expected {text(m.expected)}, got {text(m.got)})"))

    def fn(raw):
        code = default(raw.code, "VIOLATION")
        id = resolveFindingId(raw, gateName)
        frame = raw.frame if is_finite(raw.frame) else raw["from"] if is_finite(raw["from"]) else raw.startFrame if is_finite(raw.startFrame) else iround(raw.at
            * fps) if is_finite(raw.at) else iround(raw.time * fps) if is_finite(raw.time) else None
        until = raw.until if is_finite(raw.until) else raw.endFrame if is_finite(raw.endFrame) else raw.to if is_finite(raw.to) else frame
        src = extractMeasuredAndRequired(raw, code)
        measured, required = src.measured, src.required

        message = raw.message
        if not message:
            unit = motionUnitOf(code) if gateName == "motion" else ""
            u = f" {text(unit)}" if unit else ""
            when = "" if nil(frame) else f" at frames {text(frame)}..{text(until)}" if not nil(until) and until != frame else f" at frame {text(frame)}"
            valText = f" {text(fmtNum(measured))}{u}" if not nil(measured) else ""
            limText = "" if nil(required) else f" (limit {text(js_join([fmtNum(v) for v in required], "..") if isinstance(required, list) else fmtNum(required))}{u})"
            message = f"{text(id)}: {text(replace(code.lower(), Regex("_", "g"), " "))}{valText}{limText}{when}"
        elif gateName == "appearances" and not nil(measured) and not Regex("\\blimit\\b", "i").test(message):
            message += f" (measured {text(fmtNum(measured))}, limit {text(fmtNum(required))})" if not nil(required) else f" (measured {text(fmtNum(measured))})"
        elif not nil(required) and not Regex("\\b(limit|required|at least|at most|within|max|min|must be|below|above|under|over)\\b|<=|>=",
                "i").test(message):
            limVal = js_join([fmtNum(v) for v in required], "..") if isinstance(required,
                list) else f"{text(fmtNum(required * 1000))} mm" if code == "ANCHOR_CONTRACT" and is_number(required) else f"{text(fmtNum(required))} px" if code == "TOO_SMALL" and gateName == "mirrors" and is_number(required) else fmtNum(required)
            message = f"{text(message)} (limit {text(limVal)})"

        fixHint = formatSuggestedFix(raw.suggestedFix) or defaultAdvice(gateName, code)
        if fixHint and not Regex("frees it|; ").test(message):
            message = f"{text(message)}; {text(fixHint)}"

        return merge(Obj(gate=gateName, code=code, id=id, frame=frame, until=until, message=message, measured=measured,
            required=required), Obj({"partA": default(raw.partA, None), "with": default(raw["with"], None),
            "from": default(raw["from"], None)}) if code == "ACCEPT_NOT_NEEDED" else Obj())
    return [fn(v) for v in rawList]

# ── Count Extraction & Blindness Detection ───────────────────────────────────
def normalizeCheckedCounts(raw):
    if nil(raw):
        return None
    if is_number(raw):
        return Obj(items=raw) if is_finite(raw) else Obj(__invalid=True, key="items", value=raw)
    if is_object(raw) and not isinstance(raw, list):
        out = Obj()
        count = 0
        for k, v in entries(raw):
            if not is_number(v) or not is_finite(v):
                return Obj(__invalid=True, key=k, value=v)
            out[k] = v
            count += 1
        return out if count > 0 else None
    return Obj(__invalid=True, key="checked", value=raw)

def evaluateBlindness(report, checked, mayBeZero, findings):
    if isinstance(get(report, "blindWhy"), str) and report.blindWhy:
        return report.blindWhy
    if is_finite(get(report, "framesAsked")) and is_finite(get(report,
            "framesDone")) and report.framesDone < report.framesAsked:
        return f"completed {text(report.framesDone)} of {text(report.framesAsked)} frames"
    if not checked:
        return "gate reported no counts"
    if checked.__invalid:
        return f"count \"{text(checked.key)}\" is invalid ({text(checked.value)})"

    blindFinding = next((f for f in findings if BLIND_CODES.has(f.code)), undefined)
    if blindFinding:
        return blindFinding.message

    allowed = Set(default(mayBeZero, []))
    findingCodes = Set([f.code for f in findings])
    zeros = []
    positive = 0
    for k, v in entries(checked):
        if not is_finite(v) or v < 0:
            return f"count \"{text(k)}\" is invalid ({text(v)})"
        if v > 0:
            positive += 1
        elif not allowed.has(k):
            excusingCodes = at(ZERO_EXCUSED_BY_CODE, k)
            excused = excusingCodes and any(excusingCodes.has(c) for c in [*findingCodes])
            if not excused:
                zeros.append(k)
    if positive == 0:
        return "all checked counts are zero"
    if len(zeros) > 0:
        return f"count {", ".join([f"\"{text(z)}\"" for z in zeros])} was 0"
    return None

# ── Exceptions Validation & Matching ─────────────────────────────────────────
def validateExceptions(exceptions):
    if nil(exceptions):
        return []
    if not isinstance(exceptions, list):
        raise JsTypeError("auditScene: exceptions must be an array")
    def fn(ex, i):
        if not ex or not is_object(ex):
            raise RangeError(f"auditScene: exceptions[{text(i)}] must be an object")
        for field in ["gate", "code", "id", "why"]:
            if not isinstance(ex[field], str) or not ex[field].strip():
                raise RangeError(f"auditScene: exceptions[{text(i)}].{text(field)} must be a non-empty string")
            if field != "why" and WILDCARD_RE.test(ex[field]):
                raise RangeError(f"auditScene: exceptions[{text(i)}].{text(field)} cannot contain wildcards (\"{text(ex[field])}\")")
        if get(ex, "most") is not undefined and get(ex, "most") is not None and (not is_number(get(ex,
                "most")) or not is_finite(get(ex, "most"))):
            raise RangeError(f"auditScene: exceptions[{text(i)}].most must be a finite number")
        size = None
        if get(ex, "size") is not undefined and get(ex, "size") is not None:
            w = get(ex, "size")[0] if isinstance(get(ex, "size"), list) and length(get(ex,
                "size")) == 2 else get(get(ex, "size"), "width")
            h = get(ex, "size")[1] if isinstance(get(ex, "size"), list) and length(get(ex,
                "size")) == 2 else get(get(ex, "size"), "height")
            if not (is_number(w) and is_finite(w) and w > 0 and is_number(h) and is_finite(h) and h > 0):
                raise RangeError(f"auditScene: exceptions[{text(i)}].size must be [width, height] or {{ width, height }} with positive numbers")
            size = [w, h]
        return Obj(gate=get(ex, "gate").strip(), code=get(ex, "code").strip(), id=get(ex, "id").strip(),
            most=default(get(ex, "most"), None), size=size, why=get(ex, "why").strip())
    return map_with(exceptions, fn)

def withinMost(measured, required, most):
    if measured is None or measured is undefined:
        return True
    if not is_number(measured) or not is_finite(measured):
        return False
    if not is_number(most) or not is_finite(most):
        return False
    if is_number(required) and is_finite(required):
        lo = min_pair(required, most) - 1e-9
        hi = max_pair(required, most) + 1e-9
        return measured >= lo and measured <= hi
    if isinstance(required, list) and len(required) == 2 and every(required, is_finite):
        rLo, rHi = take(required, 2)
        if measured < rLo:
            return most <= rLo + 1e-9 and measured >= most - 1e-9
        if measured > rHi:
            return most >= rHi - 1e-9 and measured <= most + 1e-9
        return True
    # Without a numeric `required`, direction (upper vs lower bound) is ambiguous — refuse instead of accepting backwards.
    return False

def distanceFromRequired(measured, required):
    if not is_number(measured) or not is_finite(measured):
        return 0
    if is_number(required) and is_finite(required):
        return abs(measured - required)
    if isinstance(required, list) and len(required) == 2 and every(required, is_finite):
        if measured < required[0]:
            return required[0] - measured
        if measured > required[1]:
            return measured - required[1]
        return 0
    return abs(measured)

# ── Built-in Gates (`SCENE_GATES`) ───────────────────────────────────────────
def buildAppearancesWatch(ctx):
    if get(ctx, "watch") and is_object(get(ctx, "watch")):
        return get(ctx, "watch")
    watch = Obj()
    for name, fig in entries(get(ctx, "figures")):
        if get(fig, "root"):
            watch[name] = fig.root
    for item in get(ctx, "tags").props:
        obj, tag, underFigure = item.obj, item.tag, item.underFigure
        if underFigure:
            continue
        key = tag.id if truthy(tag.id) else obj.name
        if key and not has_own(watch, key):
            watch[key] = obj
    return watch

def makeWrappedEval(ctx):
    frames, pose = ctx.frames, ctx.pose
    start = frames[0]
    n = len(frames)
    def fn(f=undefined, *_):
        idx = rem(rem(iround(f) - start, n) + n, n)
        pose(frames[idx])
    return fn

def defineGate(spec):
    zeroWhen = spec.zeroWhen
    rest = omit(spec, "zeroWhen")
    def fn(ctx=undefined, rep=undefined, *_):
        z = [*spec.mayBeZeroOf(ctx, rep)] if callable(get(spec, "mayBeZeroOf")) else []
        for k, cond in entries(zeroWhen):
            if cond(ctx):
                z.extend(split(k, ","))
        return z
    mayBeZeroOf = fn if zeroWhen else get(spec, "mayBeZeroOf")
    return freeze_data(merge(rest, Obj(mayBeZeroOf=mayBeZeroOf) if mayBeZeroOf else Obj(),
        needs=freeze_data([*default(get(spec, "needs"), [])]), mayBeZero=freeze_data([*default(get(spec, "mayBeZero"),
        [])])))

def buildSceneGates():
    # ── Bones (`restClothes()` active) ────────────────────────────────────────
    def applies(ctx, *_):
        if not length(ctx.figureList):
            return "no active figures"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        if ctx.still:
            return "declared still"
        if not ctx.contiguous:
            return "needs contiguous frames"
        return True
    def watch(ctx, *_):
        extra = min_pair(length(ctx.frames), iround(0.5 * ctx.fps)) if ctx.loop else 0
        if length(ctx.frames) + extra < MOTION_MIN_SAMPLES:
            return None
        if abs(ctx.fps - 60) > 1e-6 or not ctx.contiguous:
            return None
        probe = createMotionEnvelopeProbe(ctx.figures)
        start = ctx.frames[0]
        n = length(ctx.frames)
        def frame(f, *_):
            probe.sample(f)
        def report(*_):
            r = probe.report()
            if not ctx.loop:
                return r
            violations = wrapLoopFindings(r.violations, start, n)
            return merge(r, ok=len(violations) == 0, violations=violations)
        return Obj(loopExtend=True, frame=frame, report=report)
    def run(ctx=undefined, *_):
        start = ctx.frames[0]
        n = length(ctx.frames)
        extra = min_pair(n, iround(0.5 * ctx.fps)) if ctx.loop else 0
        if n + extra < MOTION_MIN_SAMPLES:
            return Obj(ok=False,
                blindWhy=f"clip has only {n} frames; motion needs at least {MOTION_MIN_SAMPLES} frames (pass at least {MOTION_MIN_SAMPLES} frames or set still: true)",
                violations=[], checked=Obj(figures=length(ctx.figureList), samples=0))
        endIncl = start + n - 1 + extra
        r = auditMotionEnvelope(ctx.figures, makeWrappedEval(ctx) if ctx.loop else ctx.pose, start, endIncl,
            Obj(fps=ctx.fps))
        if not ctx.loop:
            return r
        violations = wrapLoopFindings(r.violations, start, n)
        return merge(r, ok=len(violations) == 0, violations=violations)
    motionGate = defineGate(Obj(name="motion", needs=["figures", "evalFrame", "frames"], reads="bones", applies=applies,
        watch=watch, run=run))

    def applies_2(ctx, *_):
        if not length(ctx.figureList):
            return "no active figures"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        if not ctx.contiguous:
            return "needs contiguous frames"
        return True
    def run_2(ctx=undefined, *_):
        n = length(ctx.frames)
        start = ctx.frames[0]
        end = start + n if ctx.loop else at(ctx.frames, n - 1)
        return auditHandFlips(ctx.figures, ctx.pose, start, end, Obj(fps=ctx.fps, loop=ctx.loop))
    handsGate = defineGate(Obj(name="hands", needs=["figures", "evalFrame", "frames"], reads="bones", applies=applies_2,
        run=run_2))

    def applies_3(ctx, *_):
        if not length(ctx.figureList):
            return "no active figures"
        if not length(ctx.frames):
            return "no frames"
        if length(ctx.frames) > 1 and not ctx.evalFrame:
            return "needs evalFrame"
        return True
    def run_3(ctx=undefined, *_):
        n = length(ctx.frames)
        start = ctx.frames[0]
        extra = min_pair(n, iround(0.5 * ctx.fps)) if ctx.loop and ctx.contiguous and n > 1 else 0
        runs = [[start, start + n - 1 + extra]] if ctx.contiguous else splitContiguousRuns(ctx.frames)
        evalFn = makeWrappedEval(ctx) if ctx.loop and ctx.contiguous and n > 1 else ctx.pose
        violations = []
        warnings = []
        perFigure = Obj()
        arms = 0

        for fig in ctx.figureList:
            figViols = []
            figArms = 0
            lastRep = None
            for rStart, rEnd, *_ in runs:
                r = auditArmPosture(fig, evalFn, rStart, rEnd, Obj(fps=ctx.fps))
                figViols.extend(r.violations)
                warnings.extend(default(r.warnings, []))
                figArms = max_pair(figArms, default(get(r.checked, "arms"), 0))
                lastRep = r
            violations.extend(wrapLoopFindings(figViols, start, n) if ctx.loop and ctx.contiguous and n > 1
                else figViols)
            perFigure[fig.name if truthy(fig.name) else "figure"] = lastRep
            arms += figArms

        return Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, perFigure=perFigure,
            checked=Obj(frames=n, arms=arms))
    armsGate = defineGate(Obj(name="arms", needs=["figures", "frames"], reads="bones", applies=applies_3, run=run_3))

    def applies_4(ctx, *_):
        if not ctx.talk:
            return "needs talk"
        if not length(ctx.figureList):
            return "no active figures"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        return True
    def run_4(ctx=undefined, *_):
        rec = ctx.getTalkRecording()
        project = createProjector(ctx.view.camera, ctx.view.width, ctx.view.height) if ctx.view else None
        rt = auditTalk(rec, ctx.talk, Obj(project=project, height=default(get(ctx.view, "height"), None)))
        rd = auditDarts(rec, Obj(loop=ctx.loop))
        violations = [*rt.violations, *rd.violations]
        mayBeZero = ["aside", "still", "shortLines", "hidden"]
        acts = default(ctx.talk.acts, [])
        hasSpeakers = any(a.role == "speaker" for a in acts)
        hasListeners = any(a.role == "listener" for a in acts)
        hasHands = any(not nil(a.hands) and some(a.hands, truthy) for a in acts)
        hasStrokes = any(not nil(a.hands) and any(not nil(got := get(h, "moves")) and any(m.kind == "stroke"
            and not nil(m.hit) for m in got) for h in a.hands) for a in acts)
        if not project or not hasSpeakers:
            mayBeZero.append("sizes")
        if not hasSpeakers:
            mayBeZero.append("lines")
        if not hasListeners or rt.checked.aside + rt.checked.still + rt.checked.shortLines + rt.checked.hidden > 0:
            mayBeZero.append("listeners")
        if not hasHands:
            mayBeZero.append("hands")
        if not hasStrokes:
            mayBeZero.append("strokes")
        return Obj(ok=len(violations) == 0, violations=violations, warnings=default(rt.warnings, []), rest=rt.rest,
            talk=rt, darts=rd, checked=merge(rt.checked, dartLimbs=rd.checked.limbs), mayBeZero=mayBeZero)
    talkGate = defineGate(Obj(name="talk", needs=["figures", "evalFrame", "frames", "talk"], reads="bones", 
# Tallies of optional listener dispositions that stay 0 in healthy direct conversations.
mayBeZero=["aside", "still", "shortLines", "hidden"], applies=applies_4, run=run_4))

    def applies_5(ctx, *_):
        if not ctx.life:
            return "needs life"
        if not length(ctx.figureList):
            return "no active figures"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        return True
    def run_5(ctx=undefined, *_):
        rec = ctx.getTalkRecording()
        project = createProjector(ctx.view.camera, ctx.view.width, ctx.view.height) if ctx.view else None
        rl = auditLife(rec, ctx.life, Obj(project=project, height=default(get(ctx.view, "height"), None)))
        mayBeZero = []
        if not project:
            mayBeZero.append("seconds")
        fullLoop = is_finite(ctx.life.loop) and length(ctx.frames) >= iround(ctx.life.loop * ctx.fps)
        if not fullLoop:
            mayBeZero.append("joins")
        hasActions = any(any(s.kind == "action" for s in spans) for spans in values(default(ctx.life.spans, Obj())))
        if not hasActions:
            mayBeZero.append("actions")
        return merge(rl, mayBeZero=mayBeZero)
    lifeGate = defineGate(Obj(name="life", needs=["figures", "evalFrame", "frames", "life"], reads="bones",
        applies=applies_5, run=run_5))

    # ── Cloth (drawn garments, outside `restClothes()`) ───────────────────────
    def applies_6(ctx, *_):
        if not length(ctx.figureList):
            return "no active figures"
        if not length(ctx.frames):
            return "no frames"
        if length(ctx.frames) > 1 and not ctx.evalFrame:
            return "needs evalFrame"
        return bodiesGate.applies(Obj(root=ctx.root, figures=ctx.figures))
    def run_6(ctx=undefined, *_):
        if ctx.bakedFigures.size > 0:
            raise Error(f"figure(s) {js_join([*ctx.bakedFigures], ", ")} are baked; build the scene with bake: false")
        return bodiesGate.run(Obj(root=ctx.root, figures=ctx.figures, evalFrame=ctx.pose, frames=ctx.frames,
            fps=ctx.fps, loop=ctx.loop and length(ctx.frames) > 1, stage=default(ctx.bodyStage, "quick"),
            accept=default(ctx.bodyAccepts, [])))
    bodiesEntry = defineGate(Obj(name=bodiesGate.name, needs=["root", "figures", "frames"], reads="cloth", 
# `things` is 0 without props/furniture, `skipped` is 0 with no nested solids, `gapsSkipped` is 0 on contiguous frames.
# `betweenFrames` is 0 whenever no adjacent step fits within `body_gate`'s 0.1 s sweep rule (`FRAME_GAPS_SKIPPED`).
mayBeZero=["things", "skipped",
    "gapsSkipped"], mayBeZeroOf=lambda ctx, *_: ["betweenFrames"] if not hasSweepableStep(ctx.frames,
    ctx.fps) else [], applies=applies_6, run=run_6))

    def applies_7(ctx, *_):
        if not ctx.view:
            return "needs camera"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        if not ctx.contiguous:
            return "needs contiguous frames"
        if not len(keys(buildAppearancesWatch(ctx))):
            return "no people or tagged props to watch"
        return True
    appearancesGate = defineGate(Obj(name="appearances", needs=["root", "camera", "evalFrame", "frames"], reads="cloth",
        
# Healthy scenes have zero sudden changes, so no visibility rays need to be cast for doubts.
mayBeZero=["changes",
    "rays"], applies=applies_7, run=lambda ctx=undefined, *_: auditAppearances(merge(Obj(root=ctx.root,
    camera=ctx.view.camera, width=ctx.view.width, height=ctx.view.height, evalFrame=ctx.pose, frames=ctx.frames,
    fps=ctx.fps, loop=ctx.loop, watch=buildAppearancesWatch(ctx)), Obj(director=ctx.director) if ctx.director
    else Obj()))))

    def applies_8(ctx, *_):
        if not ctx.view:
            return "needs camera"
        if length(ctx.figureList) < 2:
            return "needs at least two active figures"
        if not ctx.evalFrame:
            return "needs evalFrame"
        if length(ctx.frames) < 2:
            return "single frame"
        if not ctx.contiguous:
            return "needs contiguous frames"
        return True
    crossingsGate = defineGate(Obj(name="crossings", needs=["root", "figures", "camera", "evalFrame", "frames"],
        reads="cloth", applies=applies_8, run=lambda ctx=undefined, *_: auditSightCrossings(Obj(root=ctx.root,
        figures=ctx.figures, camera=ctx.view.camera, width=ctx.view.width, height=ctx.view.height, evalFrame=ctx.pose,
        frames=ctx.frames, fps=ctx.fps, loop=ctx.loop))))

    def run_7(ctx=undefined, *_):
        list_ = [f for f in ctx.figureList if bool(not nil(got := get(f.hair, "meshes")) and length(got))]
        frames = ctx.frames
        faults = []
        totals = Obj(head=0, face=0, hat=0, collar=0, hands=0)
        absent = Obj(head=True, face=True, hat=True, collar=True, hands=True)
        perFigure = Obj()

        for fig in list_:
            others = [o for o in ctx.figureList if o != fig]
            r = auditHair(fig, Obj(frames=length(frames), evaluate=lambda i, *_: ctx.pose(frames[i]), others=others))
            perFigure[fig.name if truthy(fig.name) else "figure"] = r
            for key in keys(totals):
                c = get(r.checks, key)
                totals[key] += default(get(c, "tested"), 0)
                if c and not c.absent:
                    absent[key] = False
            for f in default(r.faults, []):
                faults.append(merge(f,
                    id=f"{text(fig.name if truthy(fig.name) else "figure")}{f" {text(f.part)}" if f.part else ""}",
                    frame=(f.frame if nil(at(frames, f.frame)) else at(frames, f.frame)) if is_finite(f.frame)
                    else None))

        mayBeZero = [k for k in keys(absent) if absent[k]]
        return Obj(ok=len(faults) == 0, faults=faults, perFigure=perFigure, checked=totals, mayBeZero=mayBeZero)
    hairGate = defineGate(Obj(name="hair", needs=["root", "figures"], reads="cloth", applies=lambda ctx,
        *_: True if any(bool(not nil(got := get(f.hair, "meshes")) and length(got)) for f in ctx.figureList)
        else "no figures with dressed hair", run=run_7))

    def run_8(ctx=undefined, *_):
        list_ = [f for f in ctx.figureList if bool(f.footwear)]
        frames = ctx.frames
        violations = []
        totals = Obj(feet=0, planted=0, points=0, surfaces=0, trousers=0)
        perFigure = Obj()

        for fig in list_:
            ground = (lambda *_, fig=fig: default(get(get(get(get(fig.root, "parent"), "matrixWorld"), "elements"), 13),
                0)) if nil(ctx.ground) else ctx.ground
            r = auditWornFootwear(fig, Obj(frames=length(frames), evaluate=lambda i, *_: ctx.pose(frames[i]),
                ground=ground))
            perFigure[fig.name if truthy(fig.name) else "figure"] = r
            for k in keys(totals):
                totals[k] += default(get(r.checked, k), 0)
            for v in default(r.violations, []):
                violations.append(merge(v, frame=(v.frame if nil(at(frames, v.frame)) else at(frames,
                    v.frame)) if is_finite(v.frame) else None))

        return Obj(ok=len(violations) == 0, violations=violations, perFigure=perFigure, checked=totals)
    footwearGate = defineGate(Obj(name="footwear", needs=["root", "figures"], reads="cloth", 
# `planted` can be 0 when all frames are seated or airborne.
mayBeZero=["planted"], applies=lambda ctx, *_: True if any(bool(f.footwear)
    for f in ctx.figureList) else "no figures with worn footwear", run=run_8))

    # ── First Frame (posed once, dressed) ─────────────────────────────────────
    def firstFrameRootGate(name, applies, run, extra=undefined):
        if extra is undefined:
            extra = Obj()
        return defineGate(merge(Obj(name=name, needs=["root"], reads="first frame", applies=applies, run=run), extra))

    spatialGate = firstFrameRootGate("spatial", lambda c=undefined, *_: True if length(c.tags.props) + c.tags.surfaces
        + c.tags.furniture + c.tags.corridors + c.tags.doors > 0 else "no spatial tags", lambda c=undefined,
        *_: auditSceneSpatial(c.root), Obj(counts=lambda r=undefined, *_: (Obj(props=r.stats.props,
        surfaces=r.stats.surfaces, furniture=r.stats.furniture, corridors=default(r.stats.corridors, 0),
        doors=default(r.stats.doors, 0)) if get(r, "stats") else None) if nil(got := get(r, "checked")) else got,
        zeroWhen=Obj(props=lambda c=undefined, *_: not length(c.tags.props), surfaces=lambda c,
        *_: not truthy(c.tags.surfaces), furniture=lambda c=undefined, *_: not truthy(c.tags.furniture),
        corridors=lambda c=undefined, *_: not truthy(c.tags.corridors), doors=lambda c=undefined,
        *_: not truthy(c.tags.doors))))
    bordersGate = firstFrameRootGate("borders", lambda c=undefined, *_: True if c.tags.hardWalls + c.tags.borders
        + c.tags.enclosures + c.tags.exclusionZones > 0 else "no border tags", lambda c=undefined,
        *_: auditPhysicalBorders(c.root), Obj(counts=lambda r=undefined, *_: (Obj(walls=r.stats.walls,
        borders=r.stats.borders, enclosures=r.stats.enclosures, exclusionZones=r.stats.exclusionZones) if get(r,
        "stats") else None) if nil(got := get(r, "checked")) else got, zeroWhen=Obj(walls=lambda c=undefined,
        *_: not c.tags.hardWalls, borders=lambda c=undefined, *_: not truthy(c.tags.borders),
        enclosures=lambda c=undefined, *_: not truthy(c.tags.enclosures), exclusionZones=lambda c=undefined,
        *_: not truthy(c.tags.exclusionZones))))
    plausibilityGate = firstFrameRootGate("plausibility", lambda c=undefined, *_: True if c.tags.physicsBodies > 0
        else "no physical or anchor tags", lambda c=undefined, *_: auditPhysicalPlausibility(c.root),
        Obj(counts=lambda r=undefined, *_: (Obj(bodies=max_(default(get(r.stats.dimension, "checked"), 0),
        default(get(r.stats.mass, "checked"), 0), default(get(r.stats.tipping, "checked"), 0), default(get(r.stats.com,
        "checked"), 0), default(get(r.stats.anchors, "checked"), 0))) if get(r, "stats") else None) if nil(got := get(r,
        "checked")) else got))
    frameGate = defineGate(Obj(name="frame", needs=["root", "camera"], reads="first frame", applies=lambda c,
        *_: "needs camera" if not c.view else "no key props or focal targets" if c.tags.keyProps + c.tags.focals == 0
        else True, run=lambda c=undefined, *_: auditFrameSpatial(c.root, c.view.camera, merge(Obj(width=c.view.width,
        height=c.view.height), Obj(interactions=c.interactions) if c.interactions else Obj(),
        Obj() if c.captions is True else Obj(limits=Obj(ccSafeY4k=math.inf)))), noteOf=lambda c,
        *_: None if c.captions is True else "caption strip not asked for", counts=lambda r=undefined,
        *_: (Obj(keyProps=r.stats.keyProps, heads=r.stats.heads, focals=r.stats.focals, meshes=r.stats.meshes) if get(r,
        "stats") else None) if nil(got := get(r, "checked")) else got, zeroWhen=Obj(keyProps=lambda c=undefined,
        *_: not c.tags.keyProps, heads=lambda c=undefined, *_: not truthy(c.tags.heads), focals=lambda c=undefined,
        *_: not truthy(c.tags.focals))))
    def watch_2(c, *_):
        figures = []
        violations = []
        stats = None
        previous = None
        last = None
        sampled = 0
        moving = False
        strapPairs = 0
        straps = Map()
        sweptStraps = 0
        def finishStraps(entry):
            nonlocal sweptStraps
            r = entry.probe.report()
            sweptStraps += r.checked.pairs
            for v in r.violations:
                if v.code != "SURFACE_OVERLAP":
                    violations.append(v)
        def frame(f, *_):
            nonlocal previous, moving, last, strapPairs, stats, sampled
            join = f > from_end(c.frames, -1)
            if join and f != from_end(c.frames, -1) + 1:
                return
            for figure in c.figureList:
                worn = get(figure.pose, "carryProp")
                if get(get(worn, "state"),
                        "mode") != "backpack" or not isStageShown(figure.root) or not isStageShown(worn.prop):
                    continue
                entry = straps.get(figure)
                if not entry or entry.prop != worn.prop or entry.last != f - 1:
                    if entry:
                        finishStraps(entry)
                    entry = Obj(prop=worn.prop, probe=watchStraps(figure, worn.prop))
                    straps.set(figure, entry)
                entry.probe.frame(f)
                entry.last = f
                if join:
                    continue
                r = auditStrapClearance(Obj(figure=figure, prop=worn.prop))
                strapPairs += r.checked.pairs
                for v in r.violations:
                    violations.append(merge(v, frame=f))
            def fn(opts):
                obj = opts.obj
                tag = get(obj.userData.nx, "prop")
                return get(tag, "held") or get(tag, "dynamic")
            active = some(c.tags.props, fn)
            if not stats or not c.still and (active or moving):
                before = previous if f == last + 1 else None
                r = auditCollisions(c.root, Obj(figures=figures, previous=before))
                if nil(stats):
                    stats = r.stats
                sampled += 1
                for v in r.violations:
                    if join and v.code != "SWEPT_TUNNELING_COLLISION":
                        continue
                    violations.append(merge(v, frame=c.frames[0] if join else f))
            # The first loaded frame of a pickup also needs its incoming path.
            if length(c.tags.props) and not c.still:
                previous = snapshotCollisionState(c.root, figures, previous)
            moving = active
            last = f
        def report(*_):
            for entry in straps.values():
                finishStraps(entry)
            return Obj(ok=not len(violations), violations=violations, checked=merge(Obj(frames=sampled,
                props=default(get(stats, "props"), 0), furniture=default(get(stats, "furniture"), 0),
                solids=default(get(stats, "solids"), 0)), Obj(strapPairs=strapPairs, sweptStraps=sweptStraps)
                if strapPairs else Obj()))
        return Obj(loopExtend=c.loop and c.contiguous and not c.still, frame=frame, report=report)
    collisionsGate = defineGate(Obj(name="collisions", needs=["root"], reads="cloth", applies=lambda c,
        *_: length(c.tags.props) + c.tags.furniture > 0 or "no tagged props or furniture", 
# People belong to the body gate. Sample the props on the shared dressed
# walk, including pickups that are still resting on the first frame.
watch=watch_2, zeroWhen=Obj({"props": lambda c=undefined, *_: not length(c.tags.props),
    "furniture,solids": lambda c=undefined, *_: not truthy(c.tags.furniture)})))
    solidsGate = firstFrameRootGate("solids", lambda c=undefined, *_: True if c.tags.solids > 0
        else "no closed solid meshes", lambda c=undefined, *_: auditManifolds(c.root), Obj(counts=lambda r=undefined,
        *_: Obj(solids=r.checked, triangles=default(r.triangles, 0)) if is_number(get(r, "checked")) else get(r,
        "checked")))
    transformsGate = firstFrameRootGate("transforms", lambda c=undefined, *_: True if c.tags.meshes > 0
        else "no meshes", lambda c=undefined, *_: auditTransforms(c.root), Obj(counts=lambda r=undefined,
        *_: (Obj(objects=r.objects, vertices=default(r.vertices, 0)) if is_number(get(r,
        "objects")) else None) if nil(got := get(r, "checked")) else got))
    connectionsGate = firstFrameRootGate("connections", lambda c=undefined, *_: True if c.tags.lines > 0
        else "no tagged lines", lambda c=undefined, *_: auditConnections(c.root))
    pavingGate = firstFrameRootGate("paving", lambda c=undefined, *_: True if c.tags.pavings > 0 else "no paving",
        lambda c=undefined, *_: auditPaving(c.root))
    kerbsGate = firstFrameRootGate("kerbs", lambda c=undefined, *_: True if c.tags.kerbs > 0 else "no kerbs",
        lambda c=undefined, *_: auditKerbs(c.root))
    gulliesGate = firstFrameRootGate("gullies", lambda c=undefined, *_: True if c.tags.gullies > 0 else "no gullies",
        lambda c=undefined, *_: auditGullies(c.root))
    streetscapeGate = firstFrameRootGate("streetscape", lambda c=undefined, *_: True if c.tags.signTexts
        + c.tags.mountable + c.tags.streetLines + c.tags.patches > 0 else "no streetscape tags", lambda c=undefined,
        *_: auditStreetscape(c.root), Obj(zeroWhen=Obj(legibility=lambda c=undefined, *_: not c.tags.signTexts,
        mounting=lambda c=undefined, *_: not c.tags.mountable, lines=lambda c, *_: not c.tags.streetLines,
        walking=lambda c=undefined, *_: not c.tags.patches)))
    lightingGate = firstFrameRootGate("lighting", lambda c=undefined, *_: True if c.tags.emitters > 0 or (undefined
        if nil(got := get(c.pool, "emitters")) else length(got)) > 0 else "no light emitters", lambda c=undefined,
        *_: auditLighting(Obj(root=c.root, pool=default(c.pool, None))), Obj(counts=lambda r=undefined,
        *_: (Obj(emitters=r.metrics.emitters) if get(r, "metrics") else None) if nil(got := get(r,
        "checked")) else got))
    signsGate = defineGate(Obj(name="signs", needs=["root", "camera"], reads="first frame", applies=lambda c,
        *_: "needs camera" if not c.view else True if c.tags.signFields > 0 else "no signs with lettering",
        run=lambda c=undefined, *_: auditSignsSeen(c.root, Obj(camera=c.view.camera, width=c.view.width,
        height=c.view.height, frames=[c.firstFrame]))))
    mirrorsGate = defineGate(Obj(name="mirrors", needs=["root", "camera"], reads="first frame", mayBeZero=["subjects"],
        applies=lambda c, *_: "needs camera" if not c.view else "no mirrors" if not truthy(c.tags.mirrors)
        else "needs orthographic camera" if get(c.view.camera, "isPerspectiveCamera") else True, run=lambda c=undefined,
        *_: auditMirrors(c.root, Obj(camera=c.view.camera, width=c.view.width, height=c.view.height,
        frames=[c.firstFrame]))))
    purityGate = defineGate(Obj(name="purity", needs=["director", "frames"], reads="first frame", applies=lambda c,
        *_: "needs director" if not c.director or not callable(get(c.director, "signature")) else True
        if length(c.frames) >= 2 else "single frame", run=lambda c=undefined, *_: auditSeekParity(c.director,
        spreadSamples(c.frames, 12)), counts=lambda r=undefined, *_: Obj(frames=r.frames) if is_number(get(r,
        "frames")) else get(r, "checked")))

    return freeze_data([motionGate, handsGate, armsGate, talkGate, lifeGate, bodiesEntry, appearancesGate,
        crossingsGate, hairGate, footwearGate, spatialGate, bordersGate, plausibilityGate, frameGate, collisionsGate,
        solidsGate, transformsGate, connectionsGate, pavingGate, kerbsGate, gulliesGate, streetscapeGate, lightingGate,
        signsGate, mirrorsGate, purityGate])

# Frozen list of every general gate that `auditScene()` runs when applicable.
SCENE_GATES = buildSceneGates()

# Opt in to continuous triangle checks on selected dressed mesh pairs.
def watch(c, *_):
    if not c.contiguous and length(c.frames) > 1:
        raise RangeError("Surface clearance needs consecutive frames")
    probe = createSurfaceClearanceProbe(c.surfacePairs)
    end = from_end(c.frames, -1)
    def frame(f, *_):
        if f <= end + 1:
            probe.frame(f)
    return Obj(loopExtend=c.loop and length(c.frames) > 1, frame=frame, report=probe.report)
surfaceClearanceGate = freeze_data(Obj(name="surfaceClearance", reads="cloth", applies=lambda c,
    *_: not nil(c.surfacePairs) or "no surface pairs declared", watch=watch))

# ── Main Entry Point (`auditScene`) ──────────────────────────────────────────
def validateGateList(gates):
    if not isinstance(gates, list):
        raise JsTypeError("auditScene: gates must be an array")
    names = Set()
    for i in range(len(gates)):
        g = at(gates, i)
        if not g or not isinstance(get(g, "name"), str) or not get(g, "name").strip():
            raise RangeError(f"auditScene: gates[{i}] needs a non-empty name")
        if names.has(get(g, "name")):
            raise RangeError(f"auditScene: duplicate gate \"{text(get(g, "name"))}\"")
        if not callable(get(g, "applies")):
            raise RangeError(f"auditScene: gate \"{text(get(g, "name"))}\" needs an applies(input) function")
        if not callable(get(g, "run")) and not callable(get(g, "watch")):
            raise RangeError(f"auditScene: gate \"{text(get(g, "name"))}\" needs a run(input) or watch(input) function")
        names.add(get(g, "name"))
    return names

def validateInputAndOptions(input, options):
    if not input or not is_object(input):
        raise JsTypeError("auditScene: input must be an object")
    for key in keys(input):
        if not KNOWN_INPUT_KEYS.has(key):
            raise RangeError(f"auditScene: unknown input key \"{text(key)}\"")
    if not nil(options):
        if not is_object(options):
            raise JsTypeError("auditScene: options must be an object")
        for key in keys(options):
            if not KNOWN_OPTION_KEYS.has(key):
                raise RangeError(f"auditScene: unknown option \"{text(key)}\" (expected gates, expect, exceptions)")
    if input.frames is not undefined and input.frames is not None:
        if not isinstance(input.frames, list) or length(input.frames) == 0:
            raise RangeError("auditScene: frames must be a non-empty array")
    elif input.end is not undefined and input.end is not None:
        start = default(input.start, 0)
        if not is_finite(start) or not is_finite(input.end) or not input.end > start:
            raise RangeError(f"auditScene: expected finite end > start (got start={text(start)}, end={text(input.end)})")

def auditScene(input, options=undefined):
    """Runs every applicable gate from `gates` on `input` in three phases:
      1. Bones inside `restClothes()` (shared `watch` walk first, then standalone)
      2. Cloth dressed (shared `watch` walk first, then standalone; refuses resting clothes)
      3. First frame posed once, dressed (refuses resting clothes; `purity` last)

    Every gate receives its own frozen context snapshot so no gate can mutate what the next gate sees.
    """
    if options is undefined:
        options = Obj()
    totalStart = now()
    validateInputAndOptions(input, options)
    src = default(options, Obj())
    gates, expect, exceptions = fields(src, gates=undefined, expect=[], exceptions=[])
    if gates is undefined:
        gates = [*SCENE_GATES, *([] if nil(input.supportTransfers) else [supportTransferGate]),
            *([] if nil(input.surfacePairs) else [surfaceClearanceGate])]

    knownNames = validateGateList(gates)
    if not isinstance(expect, list):
        raise JsTypeError("auditScene: expect must be an array of gate names")
    for name in expect:
        if not knownNames.has(name):
            raise RangeError(f"auditScene: unknown gate \"{text(name)}\" in expect")
    excList = validateExceptions(exceptions)

    # 1. Normalize input and pose the first frame (throws if stage is switched off).
    parsed = readAuditInput(input, Obj(name="auditScene", needs=["root"]))
    rawFrames = parsed.frames if length(parsed.frames) else [default(parsed.start, 0)]
    firstFrame = rawFrames[0]
    parsed.pose(firstFrame)

    # Discover figures from root when caller left `figures` undefined; refuse empty or partial subsets omitting scene figures.
    discoveredFigures = discoverFigures(parsed.root)
    allFiguresMap = discoveredFigures if input.figures is undefined else parsed.figures
    allFiguresList = values(allFiguresMap)
    if input.figures is not undefined:
        providedSet = Set(allFiguresList)
        def fn(item):
            name, fig = take(item, 2)
            return not providedSet.has(fig) and not has_own(allFiguresMap, name)
        missing = [name for name, *_ in filter_with(entries(discoveredFigures), fn)]
        if len(missing) > 0:
            raise RangeError(f"auditScene: figures omits figure(s) present in the scene ({js_join(missing, ", ")}); omit figures to audit all of them")

    # 2. First look (clothes at rest, every frame): detect away figures and verify at least one mesh is visible.
    totalPosingMs = 0
    away = []
    activeFigures = Obj()
    anyMeshShown = False

    if len(allFiguresList) > 0:
        shownCounts = from_entries([[k, 0] for k in keys(allFiguresMap)])
        tLook = now()
        def fn_2(*_):
            nonlocal anyMeshShown
            for i in range(len(rawFrames)):
                f = rawFrames[i]
                if parsed.evalFrame:
                    parsed.pose(f)
                elif not isStageShown(parsed.root):
                    raise RangeError("auditScene: the stage is switched off; pose it through director.evaluate(frame)")
                if not anyMeshShown and hasAnyShownMesh(parsed.root):
                    anyMeshShown = True
                for name, fig in entries(allFiguresMap):
                    if get(fig, "root") and isStageShown(fig.root):
                        shownCounts[name] += 1
        restClothes(allFiguresList, fn_2)
        totalPosingMs += now() - tLook
        for name, fig in entries(allFiguresMap):
            if at(shownCounts, name) > 0:
                activeFigures[name] = fig
            else:
                away.append(name)
    else:
        anyMeshShown = hasAnyShownMesh(parsed.root)
        if not anyMeshShown and parsed.evalFrame and len(rawFrames) > 1:
            tLook = now()
            i = 1
            while i < len(rawFrames) and not anyMeshShown:
                parsed.pose(rawFrames[i])
                if hasAnyShownMesh(parsed.root):
                    anyMeshShown = True
                i += 1
            parsed.pose(firstFrame)
            totalPosingMs += now() - tLook

    activeFiguresList = values(activeFigures)
    allAway = len(allFiguresList) > 0 and len(activeFiguresList) == 0

    # 3. Read scene tags across the whole tree (hidden or not) and ask each gate if it applies.
    src_2 = scanScene(parsed.root, activeFiguresList)
    tags, bakedFigures = src_2.tags, src_2.bakedFigures
    allMeshesHidden = tags.meshes > 0 and not anyMeshShown
    contiguous = isContiguousUnit(rawFrames)

    currentPoseMs = 0
    poseCallCount = 0
    def timedPose(f, *_):
        nonlocal poseCallCount, currentPoseMs
        poseCallCount += 1
        t0 = now()
        if callable(f):
            f()
            parsed.root.updateMatrixWorld(True)
        else:
            parsed.pose(f)
        currentPoseMs += now() - t0
    def forbidPoseInWatchFrame():
        raise Error("auditScene: watcher.frame() must not re-pose the scene during a shared walk")

    cachedTalkRec = None
    def getTalkRecording(*_):
        nonlocal cachedTalkRec
        if not cachedTalkRec:
            n = len(rawFrames)
            if contiguous:
                cachedTalkRec = recordTalk(activeFigures, timedPose, rawFrames[0], at(rawFrames, n - 1),
                    Obj(fps=parsed.fps))
            else:
                cachedTalkRec = recordTalk(activeFigures, lambda i=undefined, *_: timedPose(rawFrames[i]), 0, n - 1,
                    Obj(fps=parsed.fps))
        return cachedTalkRec

    baseCtx = Obj(root=parsed.root, camera=default(get(parsed.view, "camera") if nil(input.camera) else input.camera,
        None), width=default(input.width if nil(got := get(parsed.view, "width")) else got, None),
        height=default(input.height if nil(got_2 := get(parsed.view, "height")) else got_2, None), view=parsed.view,
        start=rawFrames[0], end=rawFrames[len(rawFrames) - 1] + 1, firstFrame=firstFrame, fps=parsed.fps,
        loop=parsed.loop, still=input.still is True, contiguous=contiguous, talk=default(input.talk, None),
        life=default(input.life, None), director=default(input.director, None), captions=input.captions is True,
        interactions=default(input.interactions, None), supportTransfers=default(input.supportTransfers, None),
        surfacePairs=default(input.surfacePairs, None), bodyAccepts=default(input.bodyAccepts, []),
        bodyStage=default(input.bodyStage, "quick"), pool=default(input.pool, None), watch=default(input.watch, None),
        ground=default(input.ground, None), bakedFigures=Set(bakedFigures), getTalkRecording=getTalkRecording)

    def makeGateCtx(opts=undefined):
        """Fresh isolated, frozen context per gate so no gate can mutate what the next gate sees."""
        poseFn, hideDirector = fields(opts, poseFn=timedPose, hideDirector=False)
        return freeze_data(merge(baseCtx, director=None if hideDirector else baseCtx.director,
            figures=freeze_data(merge(activeFigures)), figureList=freeze_data([*activeFiguresList]),
            allFigures=freeze_data(merge(allFiguresMap)), frames=freeze_data([*rawFrames]), tags=freeze_data(merge(tags,
            props=freeze_data([*tags.props]))), bakedFigures=Set(bakedFigures), evalFrame=poseFn if parsed.evalFrame
            else None, pose=poseFn))

    def snapshotVis():
        snap = []
        def fn(o, *_):
            snap.extend([o, o.visible])
        parsed.root.traverse(fn)
        return snap
    def restoreVis(snap):
        for i in range(0, len(snap), 2):
            if snap[i].visible != at(snap, i + 1):
                snap[i].visible = snap[i + 1]

    def gateResult(name, state, why, opts=undefined):
        checked, findings, ms, posing, report = fields(opts, checked=None, findings=[], ms=0, posing=0, report=None)
        return Obj(name=name, state=state, why=why, checked=checked, findings=findings, ms=ms, posing=posing,
            report=report)

    resultsByName = Map()
    applicable = Obj({"bones": [], "cloth": [], "first frame": []})

    for gate in gates:
        appliesRes = undefined
        try:
            appliesRes = gate.applies(makeGateCtx())
        except Error as err:
            resultsByName.set(gate.name, gateResult(gate.name, "blind",
                f"applies threw: {text(get(err, "message") or text(err))}"))
            continue

        if appliesRes is not True:
            needsText = f"needs {js_join(gate.needs, ", ")}" if isinstance(gate.needs,
                list) and length(gate.needs) else "does not apply"
            why = appliesRes.strip() if isinstance(appliesRes, str) and appliesRes.strip() else needsText
            resultsByName.set(gate.name, gateResult(gate.name, "not needed", why))
            continue

        bucket = gate.reads if gate.reads == "bones" or gate.reads == "first frame" else "cloth"
        applicable[bucket].append(gate)

    allWarnings = []
    metaCtx = makeGateCtx()

    def finalizeGate(gate, rawReport, elapsedMs, poseMs, caughtError=undefined):
        if caughtError is undefined:
            caughtError = None
        if caughtError:
            msg = get(caughtError, "message") or text(caughtError)
            bakedHint = f"{text(msg)} (build the scene with bake: false)" if Regex("baked|bake:\\s*false|drawn parts found",
                "i").test(msg) and not Regex("bake:\\s*false", "i").test(msg) else msg
            resultsByName.set(get(gate, "name"), gateResult(get(gate, "name"), "blind", bakedHint,
                Obj(ms=round(max_pair(0, elapsedMs - poseMs)), posing=round(poseMs))))
            return

        rawCounts = gate.counts(rawReport) if callable(get(gate, "counts")) else get(rawReport, "checked")
        checked = normalizeCheckedCounts(rawCounts)
        findings = normalizeFindings(get(gate, "name"), rawReport, parsed.fps)
        mayBeZero = [*(get(gate, "mayBeZero") if isinstance(get(gate, "mayBeZero"), list) else []),
            *(gate.mayBeZeroOf(metaCtx, rawReport) if callable(get(gate, "mayBeZeroOf")) else []),
            *(rawReport.mayBeZero if isinstance(get(rawReport, "mayBeZero"), list) else [])]

        if isinstance(get(rawReport, "warnings"), list):
            for w in rawReport.warnings:
                allWarnings.append(merge(Obj(gate=get(gate, "name")), Obj(message=w) if isinstance(w, str) else w))

        blindWhy = evaluateBlindness(rawReport, checked, mayBeZero, findings)
        note = gate.noteOf(metaCtx, rawReport) if callable(get(gate, "noteOf")) else None
        state = "blind" if blindWhy else "found" if len(findings) > 0 or get(rawReport, "ok") is False else "clean"
        finalFindings = [Obj(gate=get(gate, "name"), code="GATE_FAILED", id=get(gate, "name"), frame=None, until=None,
            message=f"{text(get(gate, "name"))} returned ok: false", measured=None,
            required=None)] if state == "found" and len(findings) == 0 else findings

        resultsByName.set(get(gate, "name"), gateResult(get(gate, "name"), state, default(blindWhy, note),
            Obj(checked=None if get(checked, "__invalid") else checked, findings=[] if state == "blind"
            else finalFindings, ms=round(max_pair(0, elapsedMs - poseMs)), posing=round(poseMs), report=rawReport)))

    def runStandalone(gate, opts=undefined):
        nonlocal currentPoseMs, poseCallCount, totalPosingMs
        opts = default(opts, Obj())
        restoreFirstFrameAfter = opts.restoreFirstFrameAfter
        if restoreFirstFrameAfter is undefined:
            restoreFirstFrameAfter = False
        currentPoseMs = 0
        poseCallCount = 0
        visSnap = snapshotVis()
        t0 = now()
        try:
            rep = gate.run(makeGateCtx())
            elapsed = now() - t0
            totalPosingMs += currentPoseMs
            finalizeGate(gate, rep, elapsed, currentPoseMs, None)
        except Error as err:
            elapsed = now() - t0
            totalPosingMs += currentPoseMs
            finalizeGate(gate, None, elapsed, currentPoseMs, err)
        finally:
            restoreVis(visSnap)
            if restoreFirstFrameAfter and poseCallCount > 0:
                tRestore = now()
                parsed.pose(firstFrame)
                totalPosingMs += now() - tRestore

    def runWatchedPhase(gateList):
        nonlocal totalPosingMs, currentPoseMs, poseCallCount
        watchers = []
        standalone = []
        activeFrameWalk = False
        def guardPose(f=undefined, *_):
            if activeFrameWalk:
                forbidPoseInWatchFrame()
            return timedPose(f)

        for gate in gateList:
            if callable(get(gate, "watch")):
                t0 = now()
                try:
                    w = gate.watch(makeGateCtx(Obj(poseFn=guardPose, hideDirector=True)))
                    initMs = now() - t0
                    if w and callable(get(w, "frame")) and callable(get(w, "report")):
                        watchers.append(Obj(gate=gate, watcher=w, ms=initMs, failed=None))
                    else:
                        standalone.append(gate)
                except Error as err:
                    finalizeGate(gate, None, now() - t0, 0, err)
            else:
                standalone.append(gate)

        if len(watchers) > 0:
            n = len(rawFrames)
            needLoopExtend = parsed.loop and n > 1 and any(w.watcher.loopExtend for w in watchers)
            extra = min_pair(n, iround(0.5 * parsed.fps)) if needLoopExtend else 0
            start = rawFrames[0]
            lastPosedFrame = firstFrame

            for k in range(n + extra):
                poseFrame = rawFrames[rem(k, n)]
                lastPosedFrame = poseFrame
                tPose = now()
                parsed.pose(poseFrame)
                totalPosingMs += now() - tPose

                visSnap = snapshotVis()
                for item in watchers:
                    if item.failed:
                        continue
                    if k >= n and not item.watcher.loopExtend:
                        continue
                    logicalFrame = rawFrames[k] if k < n else start + k
                    t0 = now()
                    activeFrameWalk = True
                    try:
                        item.watcher.frame(logicalFrame)
                    except Error as err:
                        item.failed = err
                    finally:
                        activeFrameWalk = False
                        restoreVis(visSnap)
                    item.ms += now() - t0

            for item in watchers:
                if item.failed:
                    finalizeGate(item.gate, None, item.ms, 0, item.failed)
                    continue
                currentPoseMs = 0
                poseCallCount = 0
                visSnap = snapshotVis()
                t0 = now()
                try:
                    rep = item.watcher.report()
                    repElapsed = now() - t0
                    totalPosingMs += currentPoseMs
                    finalizeGate(item.gate, rep, item.ms + repElapsed, currentPoseMs, None)
                except Error as err:
                    repElapsed = now() - t0
                    totalPosingMs += currentPoseMs
                    finalizeGate(item.gate, None, item.ms + repElapsed, currentPoseMs, err)
                finally:
                    restoreVis(visSnap)
                    if poseCallCount > 0:
                        tRestore = now()
                        parsed.pose(lastPosedFrame)
                        totalPosingMs += now() - tRestore

        for gate in standalone:
            runStandalone(gate)

    # 4. Bones: inside `restClothes()`
    if length(applicable.bones) > 0:
        def fn_3(*_):
            runWatchedPhase(applicable.bones)
        restClothes(allFiguresList, fn_3)

    # 5. Cloth: dressed walk, outside `restClothes()` — refuse if caller wrapped auditScene inside restClothes().
    if length(applicable.cloth) > 0:
        assertClothesDraped(allFiguresList, "auditScene")
        runWatchedPhase(applicable.cloth)

    # 6. First frame: posed once, dressed — refuse if clothes are at rest; restore firstFrame if a gate re-poses.
    if length(applicable["first frame"]) > 0:
        assertClothesDraped(allFiguresList, "auditScene")
        tPose = now()
        parsed.pose(firstFrame)
        totalPosingMs += now() - tPose
        ordered = [*[g for g in applicable["first frame"] if g.name != "purity"],
            *[g for g in applicable["first frame"] if g.name == "purity"]]
        for gate in ordered:
            runStandalone(gate, Obj(restoreFirstFrameAfter=gate.name != "purity"))

    # ── Apply Exceptions, Expect, All-Away, All-Hidden, and Blindness ──────────
    def makeViolation(gate, code, id, message, extra=undefined):
        if extra is undefined:
            extra = Obj()
        return merge(Obj(gate=gate, code=code, id=id, frame=None, until=None, message=message, measured=None,
            required=None), extra)
    viewW = baseCtx.width
    viewH = baseCtx.height
    activeExcList = [ex for ex in excList if ex.size is None or is_finite(viewW) and is_finite(viewH) and abs(ex.size[0]
        - viewW) < 1e-6 and abs(ex.size[1] - viewH) < 1e-6]
    usedExc = [Obj(ex=ex, count=0, worstMeasured=None, worstDist=-1, required=None) for ex in activeExcList]
    violations = []
    gateEntries = []
    gatesRan = 0

    if allAway:
        violations.append(makeViolation("scene", "ALL_FIGURES_AWAY", js_join(away, ", "),
            f"all {len(away)} figure(s) are switched off in every frame ({js_join(away, ", ")}); show at least one figure",
            Obj(measured=0, required=len(away))))
    if allMeshesHidden:
        violations.append(makeViolation("scene", "ALL_MESHES_HIDDEN", parsed.root.name if truthy(parsed.root.name)
            else "scene",
            f"all {text(tags.meshes)} mesh(es) in the scene are hidden in every frame; switch on at least one visible mesh",
            Obj(measured=0, required=tags.meshes)))

    for gate in gates:
        entry = resultsByName.get(gate.name)
        if entry.state == "blind":
            violations.append(makeViolation(gate.name, "GATE_BLIND", gate.name,
                f"gate \"{text(gate.name)}\" was blind: {text(entry.why)}"))
            gateEntries.append(entry)
            continue
        if entry.state == "not needed":
            gateEntries.append(entry)
            continue

        gatesRan += 1
        kept = []
        for f in entry.findings:
            idx = next((i_ for i_, ex in enumerate(activeExcList) if ex.gate == f.gate and ex.code == f.code
                and same(ex.id, f.id) and withinMost(f.measured, f.required, ex.most)), -1)
            if idx >= 0:
                rec = usedExc[idx]
                rec.count += 1
                dist = distanceFromRequired(f.measured, f.required)
                if rec.worstDist < 0 or dist > rec.worstDist:
                    rec.worstDist = dist
                    rec.worstMeasured = f.measured
                    rec.required = f.required
            else:
                kept.append(f)

        violations.extend(kept)
        gateEntries.append(merge(entry, state="found" if len(kept) > 0 else "clean", findings=kept))

    accepted = []
    for rec in usedExc:
        if rec.count > 0:
            accepted.append(Obj(gate=rec.ex.gate, code=rec.ex.code, id=rec.ex.id, measured=rec.worstMeasured,
                required=rec.required, most=rec.ex.most, count=rec.count, why=rec.ex.why))
        else:
            violations.append(makeViolation(rec.ex.gate, "EXCEPTION_NOT_NEEDED", rec.ex.id,
                f"exception for {text(rec.ex.gate)}/{text(rec.ex.code)} on \"{text(rec.ex.id)}\" was not needed; remove it from gateExceptions",
                Obj(forCode=rec.ex.code, required=rec.ex.most)))

    for name in expect:
        entry = resultsByName.get(name)
        if get(entry, "state") == "not needed":
            violations.append(makeViolation(name, "GATE_EXPECTED", name,
                f"expected gate \"{text(name)}\" did not run ({text(entry.why)})", Obj(measured=0, required=1)))

    totalMs = round(now() - totalStart)
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=allWarnings, accepted=accepted,
        away=away, gates=gateEntries, ms=totalMs, posing=round(totalPosingMs)), Obj(gates=gatesRan,
        frames=len(rawFrames)), Obj(name="auditScene"))

