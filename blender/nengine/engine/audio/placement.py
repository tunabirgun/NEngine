# SPDX-License-Identifier: MIT
# Translated from src/audio/placement.js. Do not edit.
"""NEngine Sound Placement: Distance, Room, Pan, and Gain for One Source

Turns a source position, a listener, and a space into plain numbers a mixer can use. Gain comes
from the reference levels in `levels.js`, never from the level at which a clip was generated.

  pan            equal-power, from the angle to the listener's right axis
  delay          travel time at 343 m/s
  lowpassHz      where air absorption has taken 3 dB (0.00128 dB per metre and kHz squared, close
                 to ISO 9613-1 at 20 degrees C and 50% humidity), lowered further by obstruction
  tone           what a close recording has to lose to sound that far away, see `distanceTone`
  reverbDb       reverberant level relative to the direct sound, 20 log10(distance / critical
                 distance)

Indoor spaces come from the acoustics data the indoor settings carry (volume and surfaces),
through Sabine's formula. Outdoor spaces are working values: no single formula covers a street.
"""
import math
from ..js import (Obj, RangeError, at, default, div, every, fields, fold, freeze_data, get, has_own, includes, iround,
    is_finite, join, keys as js_keys, merge, power, same, text, undefined)
from .levels import (GAIN_LAW, clipGain, levelAtListener, levelClass, playbackLufs)

SPEED_OF_SOUND_AIR = 343

# Working absorption coefficients around 500 to 1000 Hz, rounded from common textbook tables.
# Names match as parts of a material name, and a compound name takes the mean of its parts.
ABSORPTION = freeze_data(Obj(marble=0.01, limestone=0.03, ashlar=0.03, stone=0.03, terrazzo=0.02, granite_gravel=0.5,
    tile=0.02, brick=0.04, concrete=0.02, plaster=0.04, limewash=0.04, fresco=0.03, glass=0.04, glazed=0.04, water=0.01,
    oak=0.08, walnut=0.08, cypress=0.09, timber=0.09, boiserie=0.09, carpet=0.35, kilim=0.2, tatami=0.35, washi=0.2,
    earth=0.08, acoustic_tile=0.7, access_tile=0.05))
OPENING_AREA = 1.5  # m2 of open air per opening, counted as fully absorbing
FURNISHING = 0.18  # absorption added per m2 of floor for people and furniture

def absorptionOf(material):
    name = text(material)
    keys = [k for k in js_keys(ABSORPTION) if includes(name, k)]
    keys = [k for k in keys if not any(not same(o, k) and includes(o, k) for o in keys)]
    return div(fold(keys, lambda s, k: s + ABSORPTION[k], 0), len(keys)) if len(keys) else 0.06

def roomSpace(opts=undefined, opts_2=undefined):
    """Space from an indoor setting's `userData.info.acoustics` (`{ volume, surfaces, openings }`).
    `furnishing` replaces the default absorption for people and furniture, per m2 of floor.
    """
    volume, surfaces, openings = fields(opts, volume=undefined, surfaces=undefined, openings=0)
    opts_2 = default(opts_2, Obj())
    furnishing = opts_2.furnishing
    if furnishing is undefined:
        furnishing = FURNISHING
    if not volume > 0 or not isinstance(surfaces, list) or not len(surfaces):
        raise RangeError("roomSpace: expected acoustics with a positive volume and a list of surfaces")
    area = fold(surfaces, lambda s, r: s + r.area, 0)
    absorption = fold(surfaces, lambda s, r: s + r.area * absorptionOf(r.material),
        0) + openings * OPENING_AREA + surfaces[0].area * furnishing
    rt60 = div(0.161 * volume, absorption + 0.008 * volume)
    return freeze_data(Obj(id="room", indoor=True, rt60=min(12, rt60), criticalDistance=0.057 * math.sqrt(div(volume,
        rt60)), preDelayMs=1000 * div(4 * volume, area) / SPEED_OF_SOUND_AIR / 2, maxPan=0.75))

def outdoor(id, rt60, criticalDistance, preDelayMs, maxPan):
    return freeze_data(Obj(id=id, indoor=False, rt60=rt60, criticalDistance=criticalDistance, preDelayMs=preDelayMs,
        maxPan=maxPan))

# Outdoor spaces, working values. `criticalDistance` is where reflections match the direct sound.
OUTDOOR_SPACES = freeze_data(Obj(open=outdoor("open", 0.3, 60, 60, 0.9), street=outdoor("street", 0.9, 8, 14, 0.8),
    courtyard=outdoor("courtyard", 1.1, 7, 18, 0.8), garden=outdoor("garden", 0.5, 20, 30, 0.85),
    square=outdoor("square", 1.0, 18, 45, 0.85), valley=outdoor("valley", 1.8, 40, 220, 0.85), forest=outdoor("forest",
    1.2, 16, 40, 0.85)))

SPACE_BY_SETTING = freeze_data(Obj(greek_stoa="square", ottoman_courtyard="courtyard", medieval_cloister="courtyard",
    zen_garden="garden", gas_lit_street="street", desert_ruins="open", steppe_camp="open", historic_harbour="square",
    covered_bazaar="street", alpine_pass="valley"))

def resolveSpace(space=undefined):
    """Space from a name, an outdoor setting key, indoor acoustics data, or a space object."""
    if space is undefined:
        space = "open"
    if isinstance(space, str):
        key = default(at(SPACE_BY_SETTING, space), space)
        if has_own(OUTDOOR_SPACES, key):
            return OUTDOOR_SPACES[key]
        raise RangeError(f"resolveSpace: unknown space \"{space}\" (expected {join([*js_keys(OUTDOOR_SPACES), *js_keys(SPACE_BY_SETTING)], ", ")}, or acoustics data)")
    if get(space, "surfaces"):
        return roomSpace(space)
    if get(space, "rt60") > 0 and space.criticalDistance > 0:
        return merge(Obj(id="custom", indoor=False, preDelayMs=20, maxPan=0.85), space)
    raise RangeError("resolveSpace: expected a space name, indoor acoustics data, or { rt60, criticalDistance }")

# Working obstruction losses in dB.
OBSTRUCTION_DB = freeze_data(Obj(none=0, open_window=5, corner=10, closed_door=15, closed_window=20, wall=40))

def equalPowerPan(pan):
    a = 0.25 * math.pi * (max(-1, min(1, pan)) + 1)
    return Obj(left=math.cos(a), right=math.sin(a))

def isPoint(v):
    return isinstance(v, list) and len(v) == 3 and every(v, is_finite)

def distanceTone(distance, opts=undefined):
    """What a close recording loses on the way to a listener `distance` metres off.

      highHz     where 3 dB of the treble are gone, 12 dB per octave above
      bodyDb     taken off below `bodyHz`: the chest and the boom of a near microphone
      lowHz      nothing useful comes through below
      softenMs   time in which a step or a hand sound comes in; 0 for a voice

    `turned` runs from 0, facing the listener, to 1, facing away. `highHz` is what an opening or
    a wall lets through; way and wall each take their share, one after the other. A take that still sounds near may be given the tone of a longer way than its real one.
    """
    turned, event, highHz = fields(opts, turned=0, event=False, highHz=math.inf)
    if not distance > 0 or not (turned >= 0 and turned <= 1):
        raise RangeError("distanceTone: expected a positive distance and turned from 0 to 1")
    air = div(9500, 1 + distance / 13) * (1 - 0.55 * turned)
    return freeze_data(Obj(distance=distance, highHz=iround(div(1, math.hypot(div(1, air), div(1, highHz)))),
        bodyDb=min(11, 3 + 0.35 * distance), bodyHz=250, lowHz=110, softenMs=12 if event else 0))

def planPlacement(opts, opts_2=undefined):
    """Plans one source.

      source    `{ level, position, offsetDb, obstruction, turned, clip }`: a class of `levels.js`, metres,
                a key of `OBSTRUCTION_DB` or dB, how far a speaker faces away (0 to 1), and optionally
                the clip's `{ loudness, truePeak }`
      listener  `{ position, right }`; `right` is the unit axis to the listener's right
      space     see `resolveSpace`
    """
    level, position, offsetDb, obstruction, turned, clip = fields(opts, level=undefined, position=undefined, offsetDb=0,
        obstruction=0, turned=0, clip=None)
    listener, space, law = fields(opts_2, listener=Obj(), space="open", law=GAIN_LAW)
    fn = "planPlacement"
    ear, right = fields(listener, position=[0, 1.6, 0], right=[1, 0, 0])
    if not isPoint(position) or not isPoint(ear) or not isPoint(right):
        raise RangeError(f"{fn}: positions and the right axis must be [x, y, z]")
    obstructionDb = OBSTRUCTION_DB[obstruction] if isinstance(obstruction, str) else obstruction
    if not obstructionDb >= 0:
        raise RangeError(f"{fn}: unknown obstruction \"{text(obstruction)}\" (expected {join(js_keys(OBSTRUCTION_DB), ", ")} or dB)")
    c = levelClass(level)
    s = resolveSpace(space)
    d = [position[i] - ear[i] for i in [0, 1, 2]]
    distance = max(0.3, math.hypot(*d))
    options = Obj(distance=distance, offsetDb=offsetDb, obstructionDb=obstructionDb)
    levelDb = levelAtListener(level, options)
    side = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / distance
    # Beds and far fields surround the listener, so they are not panned to a point.
    pan = 0 if c.at == "listener" else max(-s.maxPan, min(s.maxPan, side))
    air = 1000 * math.sqrt(3 / (0.00128 * distance))
    return freeze_data(Obj(level=level, distance=distance, levelDb=levelDb, lufs=playbackLufs(levelDb, law),
        audible=levelDb >= law.audibleDb, pan=pan, gains=freeze_data(equalPowerPan(pan)),
        delay=distance / SPEED_OF_SOUND_AIR, lowpassHz=iround(min(20000, air, 16000 * power(10, -obstructionDb / 24))), 
# Sounds given at the listener already carry their distance.
tone=None if c.at == "listener" else distanceTone(distance, Obj(turned=turned, event=c.measure == "fast",
    highHz=16000 * power(10, -obstructionDb / 24))), reverbDb=None if c.at == "listener" else max(-30,
    20 * math.log10(div(distance,
    s.criticalDistance))) + obstructionDb / 2, rt60=s.rt60, preDelayMs=s.preDelayMs, space=s.id, clip=freeze_data(clipGain(level,
    clip, options, law)) if clip else None))

