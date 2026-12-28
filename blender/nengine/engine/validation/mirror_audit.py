# SPDX-License-Identifier: MIT
# Translated from src/validation/mirror_audit.js. Do not edit.
"""NEngine Mirror Audit (Pure CPU)

A mirror can be drawn without fault and still show nothing: for a parallel camera it looks one way only. `auditMirrors()`
follows the line of sight of a camera into every glass and out again and asks

  TURNED_AWAY    does the glass face the camera?
  BLOCKED        does something stand between the camera and the glass?
  SEES_NOTHING   does the line meet anything after the glass, or only the empty stage?
  SUBJECT_LOST   are the things it is meant to show inside the glass, with a free line to them?
  TOO_SMALL      is the glass large enough in the picture to read what it shows?
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Set, default, div, fields, fixed, freeze_data, get, irange, iround,
    is_finite, length, max_, max_pair, merge, min_, min_pair, nil, sort, text, truthy, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from ..core.math import DEG
from ..core.mirror import mirrorPane, mirrorSight, seenInMirror, sightOf
from .audit_input import readAuditInput
from .sight import createSight, materialCovers, meshCovers

MIRROR_VIOLATION_CODES = freeze_data(["NOTHING_TESTED", "TURNED_AWAY", "BLOCKED", "SEES_NOTHING", "SUBJECT_LOST",
    "TOO_SMALL"])
MIRROR_LIMITS = freeze_data(Obj(free=0.7,  # share of the glass the camera must reach
filled=0.6,  # share of the free glass that must show something
filledWithSky=0.15,  # the same for a glass that has something to show `beyond` the scene
pixels=40,  # smaller side of the glass in the picture
subject=0.05,  # m; how close to a subject its line must pass before something else does
))

_fwd = T.Vector3()
_back = T.Vector3()

def specFromOrtho(cam):
    """Reads `{ azimuth, elevation, halfHeight }` from a parallel three.js camera."""
    cam.getWorldDirection(_fwd)
    _back.copy(_fwd).negate()
    elevation = div(math.asin(max_pair(-1, min_pair(1, _back.y))), DEG)
    horiz = math.hypot(_back.x, _back.z)
    azimuth = div(math.atan2(_back.x, _back.z), DEG) if horiz > 1e-9 else 0
    halfHeight = (cam.top - cam.bottom) / (2 * (cam.zoom or 1))
    return Obj(azimuth=azimuth, elevation=elevation, halfHeight=halfHeight)

def buildIgnore(userIgnore):
    if not truthy(userIgnore):
        return lambda o=undefined, *_: get(o.userData, "nxAtmospheric") is True
    if callable(userIgnore):
        return lambda o=undefined, *_: get(o.userData, "nxAtmospheric") is True or userIgnore(o)
    names = Set(userIgnore if isinstance(userIgnore, list) else [userIgnore])
    def fn(o=undefined, *_):
        if get(o.userData, "nxAtmospheric") is True:
            return True
        q = o
        while q:
            if truthy(q.name) and names.has(q.name):
                return True
            q = q.parent
        return False
    return fn

def auditMirrors(root=undefined, opts=undefined):
    """@param {object} root - The scene or one world
    @param {object} o
    @param {object} o.camera - A shot `{ target, azimuth, elevation, halfHeight }` or a parallel three.js `OrthographicCamera`
    @param {number} [o.width] - Width of the picture in pixels (defaults to `height * 16 / 9`)
    @param {number} [o.height] - Height of the picture in pixels
    @param {object[]} [o.shows] - What a mirror is there to show: `[{ mirror: name, points: [[x, y, z], ...] }]`
    @param {number} [o.grid] - Rays along each side of a glass
    @param {function} [o.evalFrame] - Poses the scene for multi-frame checks
    @param {number[]} [o.frames] - Frames to look at (or `start`/`end`)
    @param {number} [o.spare] - Share of frames in which a mirror may be blocked before failing (default 0)
    @returns {{ ok: boolean, checked: object, violations: object[], mirrors: object[] }} `mirrors` tells for each glass how much of it is free
      and filled, how far its line of sight falls for every metre, and the names of what it meets, the most frequent first
    """
    camera, width, height, shows, grid, limits, evalFrame, start, end, frames, spare, ignore = fields(opts,
        camera=undefined, width=None, height=1080, shows=[], grid=9, limits=Obj(), evalFrame=None, start=0, end=None,
        frames=None, spare=0, ignore=None)
    if get(camera, "isPerspectiveCamera"):
        raise RangeError("auditMirrors: perspective cameras are not supported; the reflection rules are for parallel cameras")
    isOrtho = bool(get(camera, "isOrthographicCamera"))
    if not isOrtho and (not is_finite(get(camera, "azimuth")) or not is_finite(get(camera,
            "elevation")) or not get(camera, "halfHeight") > 0):
        raise JsTypeError("auditMirrors: camera needs azimuth, elevation and halfHeight")
    if not height > 0:
        raise RangeError("auditMirrors: height must be positive")
    W = iround(height * 16 / 9) if nil(width) else width
    hasExplicitCamera = isOrtho or isinstance(camera.target, list) and is_finite(camera.distance)
    parsed = readAuditInput(Obj(root=root, camera=camera if hasExplicitCamera else None,
        width=W if hasExplicitCamera else None, height=height if hasExplicitCamera else None, evalFrame=evalFrame,
        start=start, end=end, frames=([0] if nil(end) else None) if nil(frames) else frames), Obj(name="auditMirrors",
        needs=["root", "camera", "frames"] if hasExplicitCamera else ["root", "frames"]))
    if length(parsed.frames) > 1 and not evalFrame:
        raise RangeError("auditMirrors: evalFrame is required for more than one frame")

    # Shots without explicit target + distance cast 60 m camera rays from each mirror point, matching parallel views anywhere on stage.
    shotBack = sightOf(camera).negate() if not hasExplicitCamera else None
    def toCamera(_point, out=undefined, *_):
        if out is undefined:
            out = Obj(direction=T.Vector3(), distance=0)
        if not truthy(out.direction):
            out.direction = T.Vector3()
        out.direction.copy(shotBack)
        out.distance = 60
        return out
    sightView = Obj(toCamera=toCamera) if nil(parsed.view) else parsed.view

    L = merge(MIRROR_LIMITS, limits)
    r = Obj(ok=True, checked=Obj(mirrors=0, rays=0, subjects=0, frames=length(parsed.frames)), violations=[],
        mirrors=[])
    def add(code=undefined, id=undefined, message=undefined, measured=undefined, required=undefined, *_):
        if measured is undefined:
            measured = None
        if required is undefined:
            required = None
        r.ok = False
        r.violations.append(Obj(code=code, id=id, message=message, measured=measured, required=required))
    assertClothesDraped(root, "auditMirrors")
    sight = createSight(root, sightView, Obj(ignore=buildIgnore(ignore), name="auditMirrors"))
    ray = T.Raycaster()
    seenNames = Set()
    rows = Map()

    for f in parsed.frames:
        parsed.pose(f)
        sight.refresh()
        spec = specFromOrtho(parsed.view.camera) if isOrtho else camera
        camSight = sightOf(spec)
        right = T.Vector3().crossVectors(camSight, T.Vector3(0, 1, 0)).normalize()
        up = T.Vector3().crossVectors(right, camSight)

        things = []
        panes = []
        def fn(o, *_):
            if not get(o, "isMesh"):
                return
            if o.userData.nxMirror:
                panes.append(o)
            if o.userData.nxAtmospheric is not True and meshCovers(o, 0.5):
                things.append(o)
        root.traverseVisible(fn)

        # Reflection leg travels WITH the reflected viewing direction, so front faces are already facing the ray.
        def reflectFirst(from_, direction, far, but):
            ray.set(from_, direction)
            ray.near = 1e-4
            ray.far = far
            hits = ray.intersectObjects([o for o in things if o != but] if but else things, False)
            for h in range(len(hits)):
                hit = hits[h]
                mat = hit.object.material[default(get(hit.face, "materialIndex"), 0)] if isinstance(hit.object.material,
                    list) else hit.object.material
                if materialCovers(mat, 0.5):
                    return hit
            return None

        for mesh in panes:
            id = mesh.name
            pane = mirrorPane(mesh)
            normal = T.Vector3().copy(pane.normal).transformDirection(mesh.matrixWorld)
            src = mirrorSight(normal, spec)
            direction, facing, drop = src.direction, src.facing, src.drop
            seenNames.add(id)
            row = rows.get(id)
            if not row:
                row = Obj(id=id, frames=0, facing=facing, drop=drop, lowestPixels=math.inf, sumFree=0,
                    lowestFree=math.inf, blocked=0, blockedAt=None, sumFilled=0, filledFrames=0, lowestFilled=math.inf,
                    turnedAway=None, seesNothing=None, met=Map(), metTotal=0, subjectRows=Map())
                rows.set(id, row)
            row.frames += 1
            if facing <= 0.02:
                if not row.turnedAway or facing < row.turnedAway.facing:
                    row.turnedAway = Obj(facing=facing, frame=f)
                continue
            # The glass in the picture: its corners along the camera's own axes
            xs, ys = [], []
            def place(a=undefined, b=undefined, *_):
                return T.Vector3().copy(pane.middle).addScaledVector(pane.x, a * pane.size[0]
                    / 2).addScaledVector(pane.y, b * pane.size[1] / 2).applyMatrix4(mesh.matrixWorld)
            for a, b in [[-1, -1], [1, -1], [-1, 1], [1, 1]]:
                p = place(a, b)
                xs.append(p.dot(right))
                ys.append(p.dot(up))
            pixels = div(min_pair(max_(*xs) - min_(*xs), max_(*ys) - min_(*ys)) * height, 2 * spec.halfHeight)
            if pixels < row.lowestPixels:
                row.lowestPixels = pixels

            free, filled = 0, 0
            for i in irange(grid):
                for j in irange(grid):
                    p = place(div(2 * (i + 0.5), grid) - 1, div(2 * (j + 0.5), grid) - 1)
                    r.checked.rays += 1
                    startPt = p.clone().addScaledVector(normal, 0.0005)
                    if sight.hidden(startPt, Obj(but=mesh, near=1e-4)):
                        continue
                    free += 1
                    hit = reflectFirst(startPt, direction, 60, mesh)
                    if not hit:
                        continue
                    filled += 1
                    row.met.set(hit.object.name, default(row.met.get(hit.object.name), 0) + 1)
            all_ = grid * grid
            freeShare = div(free, all_)
            row.sumFree += freeShare
            if freeShare < row.lowestFree:
                row.lowestFree = freeShare
                row.blockedAt = f
            if freeShare < L.free:
                row.blocked += 1
            row.metTotal += free
            enough = L.filledWithSky if mesh.userData.nxMirror.beyond else L.filled
            if free:
                filledShare = div(filled, free)
                row.sumFilled += filledShare
                row.filledFrames += 1
                if filledShare < row.lowestFilled:
                    row.lowestFilled = filledShare
                if filledShare < enough and (not row.seesNothing or filledShare < row.seesNothing.filled):
                    row.seesNothing = Obj(filled=filledShare, enough=enough, drop=drop)
            pIdx = 0
            for item in [s for s in shows if s.mirror == id]:
                points = item.points
                for point in points:
                    r.checked.subjects += 1
                    key = (pIdx := pIdx + 1) - 1
                    sr = row.subjectRows.get(key)
                    if not sr:
                        sr = Obj(point=point, frames=0, lost=0, sample=None)
                        row.subjectRows.set(key, sr)
                    sr.frames += 1
                    at = seenInMirror(pane, spec, point)
                    label = f"{text(id)}: the point {", ".join([fixed(v, 2) for v in point])}"
                    loss = None
                    if not at:
                        loss = Obj(message=f"{label} lies behind the glass", measured=None, required=None)
                    elif abs(at.x) > 1 or abs(at.y) > 1:
                        loss = Obj(message=f"{label} would appear beside the glass, at {fixed(at.x, 2)}, {fixed(at.y, 2)} of its half size",
                            measured=max_pair(abs(at.x), abs(at.y)), required=1)
                    else:
                        startPt = at.at.clone().addScaledVector(normal, 0.0005)
                        cover = sight.hidden(startPt, Obj(but=mesh, near=1e-4))
                        if cover:
                            loss = Obj(message=f"{label} is hidden behind {text(cover.name if truthy(cover.name) else "something")}",
                                measured=None, required=at.distance)
                        else:
                            hit = reflectFirst(startPt, direction, at.distance - L.subject, mesh)
                            if hit:
                                loss = Obj(message=f"{label} is hidden behind {text(hit.object.name if truthy(hit.object.name) else "something")}",
                                    measured=hit.distance, required=at.distance)
                    if loss:
                        sr.lost += 1
                        if nil(sr.sample):
                            sr.sample = loss

    for row_2 in rows.values():
        r.checked.mirrors += 1
        if row_2.turnedAway:
            add("TURNED_AWAY", row_2.id, f"{text(row_2.id)} shows the camera its back or its edge",
                row_2.turnedAway.facing, 0.02)
            continue
        if row_2.lowestPixels < L.pixels:
            add("TOO_SMALL", row_2.id,
                f"{text(row_2.id)} is {fixed(row_2.lowestPixels, 0)} pixels across in a picture of {text(height)}",
                row_2.lowestPixels, L.pixels)
        if div(row_2.blocked, row_2.frames) > spare:
            when = f" in frame {text(row_2.blockedAt)}" if length(parsed.frames) > 1 else ""
            add("BLOCKED", row_2.id,
                f"the camera reaches {fixed(100 * row_2.lowestFree, 0)}% of {text(row_2.id)}{when}", row_2.lowestFree,
                L.free)
        if row_2.seesNothing:
            add("SEES_NOTHING", row_2.id,
                f"{text(row_2.id)} shows something on {fixed(100 * row_2.seesNothing.filled, 0)}% of its glass; its line of sight falls {fixed(row_2.seesNothing.drop, 2)} m for every metre",
                row_2.seesNothing.filled, row_2.seesNothing.enough)
        for sr in row_2.subjectRows.values():
            if div(sr.lost, sr.frames) > spare:
                add("SUBJECT_LOST", row_2.id, sr.sample.message, sr.sample.measured, sr.sample.required)
        free = 0 if row_2.lowestFree == math.inf else row_2.lowestFree
        filled = row_2.lowestFilled if row_2.filledFrames else 0
        r.mirrors.append(Obj(id=row_2.id, pixels=row_2.lowestPixels, facing=row_2.facing, drop=row_2.drop, free=free,
            meanFree=div(row_2.sumFree, row_2.frames), blocked=div(row_2.blocked, row_2.frames), filled=filled,
            shows=[Obj(name=name, share=div(n, row_2.metTotal) if row_2.metTotal else 0) for name, n,
            *_ in sort([*row_2.met], lambda a, b: b[1] - a[1])]))

    for item_2 in shows:
        mirror = item_2.mirror
        if not seenNames.has(mirror):
            add("NOTHING_TESTED", mirror, f"there is no mirror \"{text(mirror)}\"", 0, 1)
    if not truthy(r.checked.mirrors):
        add("NOTHING_TESTED", "mirrors", "there is no mirror to look into", 0, 1)
    return r


__all__ = ["MIRROR_VIOLATION_CODES", "MIRROR_LIMITS", "auditMirrors"]
