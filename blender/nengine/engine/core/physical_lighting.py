# SPDX-License-Identifier: MIT
# Translated from src/core/physical_lighting.js. Do not edit.
"""NEngine Physical Lighting Composer (Opt-In)

Joins natural light, emitters, room bounce, exposure, and atmosphere into one lighting
state for the existing rig. The output is a `composeLighting` state, so it glides against
authored moods and uses the same fixed slots.
"""
import math
from ..js import (Obj, RangeError, assign, at, default, div, fields, freeze_data, get, is_finite, length, merge, nil,
    omit, power, remove_key, take, text, truthy, undefined, with_getters)
from . import three as T
from .lighting_rig import composeLighting, MOODS
from .lighting_palettes import EXTENDED_MOODS
from .light_color import constrainLightColor, linearLuminance, peakNormalize, whiteBalance
from .daylight import createDaylightState, daylightMood, evalDaylight
from .emitters import createEmitterPool
from .photometry import createExposure

DARK_MOOD = freeze_data(Obj(label="Dark", hemi=freeze_data(Obj(sky=freeze_data([0, 0, 0]), ground=freeze_data([0, 0,
    0]), intensity=0)), key=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0, dir=freeze_data([0, 1, 0]))),
    fill=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0, dir=freeze_data([0, 1, 0]))),
    practical=freeze_data(Obj(color=freeze_data([1, 1, 1]), intensity=0, distance=0, decay=2)),
    air=freeze_data(Obj(beam=0.085, ribbon=0.22))))

def smoothstep(a, b=undefined, x=undefined):
    u = min(1, max(0, div(x - a, b - a)))
    return u * u * (3 - 2 * u)

def illuminanceAt(state, position, opts=undefined):
    """Unoccluded illuminance in lux at `position` for a lighting state, using the renderer's
    own falloff. Without `normal`, the surface faces the net light direction.
    """
    exposureScale, normal = fields(opts, exposureScale=1, normal=None)
    parts = []
    def add(dx=undefined, dy=undefined, dz=undefined, amount=undefined, *_):
        if amount > 0:
            parts.append([dx, dy, dz, amount])
    for d in state.dirs:
        add(d.dir[0], d.dir[1], d.dir[2], d.intensity * linearLuminance(d.color))
    def toward(pos, *_):
        x = pos[0] - position[0]
        y = pos[1] - position[1]
        z = pos[2] - position[2]
        len_ = max(0.05, math.hypot(x, y, z))
        return [x / len_, y / len_, z / len_, len_]
    def falloff(len_, distance, decay):
        f = 1 / max(power(len_, decay), 0.01)
        if distance > 0:
            f *= min(1, max(0, 1 - (len_ / distance) ** 4)) ** 2
        return f
    for p in state.points:
        if not p.intensity > 0:
            continue
        x, y, z, len_ = take(toward(p.pos), 4)
        add(x, y, z, p.intensity * linearLuminance(p.color) * falloff(len_, p.distance, p.decay))
    for s in state.spots:
        if not s.intensity > 0:
            continue
        x, y, z, len_ = take(toward(s.pos), 4)
        ax = s.pos[0] - s.target[0]
        ay = s.pos[1] - s.target[1]
        az = s.pos[2] - s.target[2]
        al = got if truthy(got := math.hypot(ax, ay, az)) else 1
        cone = smoothstep(math.cos(s.angle), math.cos(s.angle * (1 - s.penumbra)), (x * ax + y * ay + z * az) / al)
        add(x, y, z, s.intensity * linearLuminance(s.color) * cone * falloff(len_, s.distance, s.decay))
    for a in state.areas if truthy(state.areas) else []:
        if not a.intensity > 0:
            continue
        x, y, z, len_ = take(toward(a.pos), 4)
        nx = a.target[0] - a.pos[0]
        ny = a.target[1] - a.pos[1]
        nz = a.target[2] - a.pos[2]
        nl = got_2 if truthy(got_2 := math.hypot(nx, ny, nz)) else 1
        face = max(0, -(x * nx + y * ny + z * nz) / nl)
        area = a.width * a.height
        add(x, y, z, div(a.intensity * linearLuminance(a.color) * area * face, len_ * len_ + area / math.pi))
    n = normal
    if not truthy(n):
        n = [0, 0, 0]
        for p in parts:
            for i in range(3):
                n[i] += p[i] * p[3]
        len__2 = math.hypot(n[0], n[1], n[2])
        n = [div(v, len__2) for v in n] if len__2 > 1e-12 else [0, 1, 0]
    total = 0
    for p in parts:
        total += p[3] * max(0, p[0] * n[0] + p[1] * n[1] + p[2] * n[2])
    up = 0.5 + 0.5 * n[1]
    total += state.hemi.intensity * (linearLuminance(state.hemi.sky) * up + linearLuminance(state.hemi.ground) * (1
        - up))
    return div(total, exposureScale)

def createPhysicalLighting(opts=undefined):
    """Creates `{ evaluate, update, meter, tone, pool, exposure, sky }`.

      emitters     Object3D root or descriptor list (optional)
      daylight     options for `evalDaylight`, or null for no natural light
      daylightFactor, groundAlbedo   see `daylightMood`
      exposure     `createExposure` result, `{ keyLux, biasStops }`, or `{ meterAt, biasStops }`
                   to meter the lit scene once at a subject position
      room         `{ surfaceArea, reflectance }` adds emitter bounce to the ambient light
      white, adaptation, constrained, theme, strength   camera balance and house envelope;
                   `strength` widens the envelope to a `LIGHT_STRENGTHS` budget
      focus, maxAreas, maxSpots, maxPoints, flicker, heroSpill, softShadows   passed to the pool
      mood         authored mood name or object; with it the pool runs in 'look' mode and
                   natural light stays as authored

    `evaluate(t, extras)` returns a lighting state; `extras` accepts everything
    `composeLighting` does, plus `daylight` to animate the sky per frame and `window` for a
    `createWindowLight` result.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createPhysicalLighting"
    emitters = opts.emitters
    if emitters is undefined:
        emitters = None
    daylight = opts.daylight
    if daylight is undefined:
        daylight = None
    daylightFactor = opts.daylightFactor
    if daylightFactor is undefined:
        daylightFactor = 1
    groundAlbedo = opts.groundAlbedo
    if groundAlbedo is undefined:
        groundAlbedo = 0.2
    room = opts.room
    if room is undefined:
        room = None
    mood = opts.mood
    if mood is undefined:
        mood = None
    white = opts.white
    if white is undefined:
        white = None
    adaptation = opts.adaptation
    if adaptation is undefined:
        adaptation = 0.75
    constrained = opts.constrained
    if constrained is undefined:
        constrained = False
    theme = opts.theme
    if theme is undefined:
        theme = undefined
    strength = opts.strength
    if strength is undefined:
        strength = "restrained"
    label = opts.label
    if label is undefined:
        label = undefined
    poolOpts = omit(opts, "emitters", "daylight", "daylightFactor", "groundAlbedo", "room", "mood", "white",
        "adaptation", "constrained", "theme", "strength", "label")
    authored = None if mood is None else (at(EXTENDED_MOODS, mood) if nil(at(MOODS, mood)) else at(MOODS,
        mood)) if isinstance(mood, str) else mood
    if mood is not None and not authored:
        raise RangeError(f"{fn}: unknown mood \"{text(mood)}\"")
    if not authored and not opts.exposure:
        raise RangeError(f"{fn}: exposure is required without an authored mood")
    meterAt = opts.exposure.meterAt if not authored and isinstance(opts.exposure.meterAt, list) else None
    exposure = None if authored else opts.exposure if opts.exposure.scale > 0 else createExposure(Obj(keyLux=1)
        if meterAt else opts.exposure)
    remove_key(poolOpts, "exposure")

    pool = createEmitterPool(emitters, merge(Obj(mode="look" if authored else "physical", exposure=exposure,
        white=white, adaptation=adaptation, constrained=constrained, theme=theme, strength=strength),
        poolOpts)) if emitters else None
    sky = createDaylightState()
    graded = constrained or white is not None
    def tone(c=undefined, role=undefined, *_):
        if role is undefined:
            role = "key"
        balanced = c if white is None else peakNormalize(whiteBalance(c, white, adaptation))
        return constrainLightColor(balanced, Obj(theme=theme, strength=strength,
            role=role)) if constrained else balanced

    def naturalMood(options):
        if not options:
            return DARK_MOOD
        evalDaylight(options, sky)
        m = daylightMood(sky, Obj(exposure=exposure, daylightFactor=daylightFactor, groundAlbedo=groundAlbedo,
            label=label))
        if not graded:
            return m
        # Balance and constrain hue; keep each light's luminous intensity.
        for l, role in [[m.key, "key"], [m.fill, "fill"]]:
            y_2 = linearLuminance(l.color)
            l.color = tone(l.color, role)
            l.intensity *= y_2 / max(1e-6, linearLuminance(l.color))
        y = linearLuminance(m.hemi.sky)
        m.hemi.sky = tone(m.hemi.sky, "ambient")
        m.hemi.intensity *= y / max(1e-6, linearLuminance(m.hemi.sky))
        return m

    def evaluate(t, extras=undefined, *_):
        if extras is undefined:
            extras = Obj()
        live = extras.daylight
        if live is undefined:
            live = daylight
        points = extras.points
        if points is undefined:
            points = []
        spots = extras.spots
        if spots is undefined:
            spots = []
        areas = extras.areas
        if areas is undefined:
            areas = None
        hemi = extras.hemi
        if hemi is undefined:
            hemi = None
        opening = extras.window
        if opening is undefined:
            opening = None
        rest = omit(extras, "daylight", "points", "spots", "areas", "hemi", "window")
        base = authored or naturalMood(live)
        lights = pool.evaluate(t) if pool else None
        ambient = hemi
        if not authored and room and lights:
            # Irradiance adds linearly, so mix the warm bounce into the sky and ground tones.
            b = pool.roomBounce(room.surfaceArea, default(room.reflectance, 0.35))
            e = b.lux * exposure.scale / max(1e-6, linearLuminance(b.color))
            up = [v * base.hemi.intensity + b.color[c] * e for c, v in enumerate(base.hemi.sky)]
            down = [v * base.hemi.intensity + b.color[c] * e * 0.8 for c, v in enumerate(base.hemi.ground)]
            peak = max([*up, 1e-9])
            ambient = merge(Obj(sky=[v / peak for v in up], ground=[v / peak for v in down], intensity=peak),
                hemi or Obj())
        areaList = [*(get(lights, "areas") or []), *(get(opening, "areas") or []),
            *(areas or [])] if areas or opening or get(lights, "areas") else None
        return composeLighting(base, merge(rest, Obj(hemi=ambient) if ambient else Obj(), Obj(points=[*lights.points,
            *points] if lights else points, spots=[*(get(lights, "spots") or []), *(get(opening, "spots") or []),
            *spots]), Obj(shafts=opening.shafts) if not nil(got := get(opening, "shafts")) and length(got) else Obj(),
            Obj(areas=areaList) if truthy(areaList) else Obj()))

    def meter(t, position, normal=undefined, *_):
        """Unoccluded lux at `position` for the scene as lit at time `t`."""
        if normal is undefined:
            normal = None
        return illuminanceAt(evaluate(t), position, Obj(exposureScale=exposure.scale if exposure else 1, normal=normal))
    if meterAt:
        # Meter with steady flames so exposure cannot depend on the sampled instant.
        keyLux = max(1e-4, meter(0, meterAt))
        src = opts.exposure
        _drop = src.meterAt
        rest = omit(src, "meterAt")
        exposure = createExposure(merge(rest, keyLux=keyLux))
        undefined if nil(pool) else pool.setExposure(exposure)

    def exposure_2(*_):
        return exposure
    return with_getters(Obj(evaluate=evaluate, meter=meter, 
# Moves flame meshes; call inside a world's `update`.
update=lambda t=undefined, *_: undefined if nil(pool) else pool.update(t), 
# Camera balance and house envelope applied to a colour, for backdrops and air.
tone=tone, pool=pool, exposure=undefined, sky=sky), exposure=exposure_2)

def createLightFlag(K, parent, opts=undefined):
    """Invisible slab that blocks light like a lighting flag. Cut-away room shells have no
    ceiling, so without one the sun or moon pours over the wall tops instead of through the
    window. It writes no colour or depth and only appears in shadow maps.
    """
    x, y, z, width, depth, height, name = fields(opts, x=0, y=2.9, z=0, width=6, depth=6, height=0.04, name="LightFlag")
    for v, k in [[width, "width"], [depth, "depth"], [height, "height"]]:
        if not v > 0 or not is_finite(v):
            raise RangeError(f"createLightFlag: {text(k)} must be positive")
    material = T.MeshBasicMaterial(Obj(colorWrite=False, depthWrite=False))
    material.name = "lightFlag"
    mesh = T.Mesh(T.BoxGeometry(width, height, depth), material)
    mesh.name = name
    mesh.position.set(x, y + height / 2, z)
    mesh.castShadow = True
    mesh.receiveShadow = False
    assign(mesh.userData, Obj(nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxAtmospheric=True))
    if parent:
        parent.add(mesh)
    return mesh

def createRoomLightFlags(K, parent, opts):
    """Flags the open sides of a cut-away room shell: the missing ceiling, both open walls, and
    the back corner, where filtered shadow lookups would let a hairline of sun past the joint.
    Returns the meshes, so a scene can hide them when no natural light is used.
    """
    width, depth, height = opts.width, opts.depth, opts.height
    def flag(name, x, y, z, w, d, h):
        return createLightFlag(K, parent, Obj(name=name, x=x, y=y, z=z, width=w, depth=d, height=h))
    return [flag("FlagCeiling", 0, height + 0.02, 0, width + 0.5, depth + 0.5, 0.04), flag("FlagRight",
        width / 2 + 0.06, 0, 0, 0.05, depth + 0.5, height), flag("FlagFront", 0, 0, depth / 2 + 0.06, width + 0.5, 0.05,
        height), flag("FlagCorner", -width / 2 - 0.12, 0, -depth / 2 - 0.02, 0.2, 0.36, height)]

def roomSurfaceArea(opts):
    """Room surface area in square metres for the bounce estimate, from a shell's `info`."""
    width, depth, height = opts.width, opts.depth, opts.height
    if not width > 0 or not depth > 0 or not height > 0:
        raise RangeError("roomSurfaceArea: width, depth, and height must be positive metres")
    return 2 * (width * depth + width * height + depth * height)

