# SPDX-License-Identifier: MIT
# Translated from src/audio/levels.js. Do not edit.
"""NEngine Sound Levels: Real-World Reference Levels and One Gain Law

Generated clips arrive at arbitrary levels. Here every sound class has a reference level in the
real world, so clips can be balanced by what they are: speech above scissors, scissors above a
purr. The playback level follows from the reference, the distance, and what stands in between,
and one compression law then fits the full range into what a phone can play.

Fields of a class: `[ref, low, high, at, measure, basis, source]`
  ref, low, high   dB(A), typical value and range
  at               'source': level at 1 m, falls with distance
                   'listener': level where the listener stands, distance already included
  measure          'fast' highest 125 ms level, for short sounds
                   'mean' mean level while the sound lasts, for speech and beds
  basis            'measured'  a published value at 1 m or without a stated distance
                   'converted' a published value moved to 1 m by 6 dB per halving of distance
                   'estimate'  a working value set between measured neighbours; no source found
  source           key of `LEVEL_SOURCES`, or null
"""
import math
from ..js import Obj, RangeError, entries, fields, freeze_data, from_entries, get, has_own, is_finite, text, undefined
LEVEL_SOURCES = freeze_data(Obj(navigator="Berger, Neitzel and Kladden, Noise Navigator Sound Level Database, version 1.8 (2015). Compiled dB(A) values, often without distance or meter setting.",
    pearsons="Pearsons, Bennett and Fidell (1977), speech at about 1 m in an anechoic room, as reported at audiologyblog.phonakpro.com (posts 834360 and 834529).",
    jakobsen="Jakobsen et al. (2021), Frontiers in Ecology and Evolution 9, 657254: source levels at 1 m, bird values after Brackenbury (1979).",
    sarradj="Sarradj (2001), ICA: rough sound power of one heeled step on laminate, 75 dB. Over a hard floor that is about 67 dB at 1 m.",
    guinness="Guinness World Records, loudest purr by a domestic cat: 67.8 dB(A). Used only as an upper bound."))

C = Obj(
# Voice. Speech levels are long means, so single syllables rise about 6 dB higher.
voice_soft=[44, 36, 50, "source", "mean", "estimate", None], voice_casual=[50, 46, 56, "source", "mean", "measured",
    "pearsons"], voice_normal=[58, 54, 65, "source", "mean", "measured", "pearsons"], voice_raised=[66, 62, 72,
    "source", "mean", "estimate", None], voice_loud=[74, 72, 76, "source", "mean", "measured",
    "pearsons"], voice_seller_call=[80, 74, 88, "source", "mean", "estimate", None], voice_shout=[85, 82, 89, "source",
    "mean", "measured", "pearsons"], voice_hum=[50, 42, 58, "source", "mean", "estimate", None], laugh_soft=[60, 52, 68,
    "source", "fast", "estimate", None], laugh_loud=[76, 68, 84, "source", "fast", "estimate", None], cough=[76, 68, 86,
    "source", "fast", "estimate", None], sigh=[44, 36, 52, "source", "fast", "estimate", None], whistling=[74, 66, 84,
    "source", "mean", "estimate", None], applause_small=[72, 66, 80, "listener", "mean", "estimate",
    None], applause_hall=[84, 78, 92, "listener", "mean", "estimate", None], crowd_quiet=[52, 46, 60, "listener",
    "mean", "measured", "navigator"], crowd_cafe=[62, 55, 68, "listener", "mean", "measured",
    "navigator"], crowd_busy=[70, 65, 80, "listener", "mean", "measured", "navigator"], crowd_far=[48, 40, 56,
    "listener", "mean", "estimate", None], prayer_call_far=[50, 40, 60, "listener", "mean", "estimate", None], 
# Animals
cat_purr=[38, 28, 55, "source", "mean", "estimate", "guinness"], cat_trill=[54, 46, 62, "source", "fast", "estimate",
    None], cat_meow=[64, 50, 78, "source", "fast", "estimate", None], cat_kitten=[56, 46, 66, "source", "fast",
    "estimate", None], cat_quarrel=[86, 76, 94, "source", "fast", "estimate", None], dog_bark=[88, 75, 100, "source",
    "fast", "measured", "navigator"], dog_puppy=[80, 70, 90, "source", "fast", "estimate", None], dog_whine=[60, 50, 70,
    "source", "fast", "estimate", None], dog_breath=[44, 36, 54, "source", "mean", "estimate", None], dog_body=[54, 46,
    64, "source", "fast", "estimate", None], gull=[88, 80, 96, "source", "fast", "estimate", None], crow=[80, 71, 90,
    "source", "fast", "converted", "navigator"], pigeon_coo=[58, 50, 66, "source", "fast", "estimate",
    None], wing_flutter=[60, 52, 68, "source", "fast", "estimate", None], songbird=[82, 70, 96, "source", "fast",
    "estimate", None], thrush_song=[95, 86, 103, "source", "fast", "measured", "jakobsen"], owl=[84, 74, 92, "source",
    "fast", "estimate", None], rooster=[105, 95, 108, "source", "fast", "measured", "jakobsen"], farm_animal=[82, 70,
    92, "source", "fast", "estimate", None], herd_bells=[58, 48, 66, "listener", "mean", "estimate",
    None], horse_hooves=[78, 70, 86, "source", "fast", "estimate", None], horse_snort=[70, 60, 80, "source", "fast",
    "estimate", None], crickets=[50, 40, 58, "listener", "mean", "measured", "navigator"], birds_far=[48, 40, 60,
    "listener", "mean", "measured", "navigator"], 
# Balls and games
ball_kick=[86, 78, 94, "source", "fast", "estimate", None], ball_bounce=[76, 68, 84, "source", "fast", "estimate",
    None], ball_table=[66, 58, 74, "source", "fast", "estimate", None], ball_marble=[58, 50, 66, "source", "fast",
    "estimate", None], bowling=[90, 84, 96, "source", "fast", "measured", "navigator"], billiards=[72, 64, 80, "source",
    "fast", "estimate", None], dice_checkers=[70, 62, 78, "source", "fast", "estimate", None], chess=[54, 46, 62,
    "source", "fast", "estimate", None], 
# Steps, canes, doors
step_soft=[40, 32, 48, "source", "fast", "estimate", None], step_shoe=[58, 50, 66, "source", "fast", "estimate",
    None], step_heel=[67, 60, 74, "source", "fast", "converted", "sarradj"], step_loose=[58, 50, 66, "source", "fast",
    "estimate", None], step_running=[66, 58, 74, "source", "fast", "estimate", None], cane_tap=[64, 56, 72, "source",
    "fast", "estimate", None], door_soft=[62, 54, 70, "source", "fast", "estimate", None], door_heavy=[80, 72, 88,
    "source", "fast", "estimate", None], shutter_wood=[74, 66, 82, "source", "fast", "estimate",
    None], shutter_metal=[90, 82, 98, "source", "fast", "estimate", None], window_frame=[62, 54, 72, "source", "fast",
    "estimate", None], cloth=[42, 34, 50, "source", "fast", "estimate", None], key_lock=[62, 54, 70, "source", "fast",
    "estimate", None], 
# Desk
pen=[36, 28, 44, "source", "mean", "estimate", None], chalk=[58, 50, 66, "source", "fast", "estimate", None], paper=[54,
    44, 64, "source", "fast", "estimate", None], typewriter=[76, 68, 84, "source", "fast", "estimate",
    None], keyboard=[56, 46, 66, "source", "fast", "estimate", None], telephone_bell=[80, 70, 88, "source", "fast",
    "measured", "navigator"], telephone_small=[58, 50, 66, "source", "fast", "estimate", None], radio_quiet=[54, 46, 62,
    "source", "mean", "estimate", None], 
# Table, kitchen, smoking
tea_glass=[62, 54, 70, "source", "fast", "estimate", None], tableware=[66, 58, 76, "source", "fast", "converted",
    "navigator"], pour=[54, 46, 64, "source", "mean", "estimate", None], pour_loud=[68, 60, 76, "source", "mean",
    "estimate", None], sip=[44, 36, 54, "source", "fast", "estimate", None], kettle=[50, 42, 60, "source", "mean",
    "estimate", None], boiling=[58, 50, 66, "source", "mean", "estimate", None], cooking=[66, 58, 76, "source", "mean",
    "estimate", None], match=[60, 52, 68, "source", "fast", "estimate", None], smoking_small=[42, 34, 52, "source",
    "fast", "estimate", None], 
# Craft and street
scissors=[52, 44, 60, "source", "fast", "estimate", None], razor=[54, 46, 62, "source", "fast", "estimate",
    None], broom=[60, 52, 68, "source", "mean", "estimate", None], hammer_small=[80, 72, 88, "source", "fast",
    "estimate", None], hammer_metal=[98, 90, 108, "source", "fast", "estimate", None], hand_saw=[82, 75, 85, "source",
    "mean", "measured", "navigator"], stone_chisel=[90, 82, 98, "source", "fast", "estimate", None], loom=[80, 72, 90,
    "source", "fast", "estimate", None], sewing_machine=[70, 66, 76, "source", "mean", "measured",
    "navigator"], chair_scrape=[70, 60, 80, "source", "fast", "estimate", None], handcart=[78, 70, 86, "source", "mean",
    "estimate", None], coins=[62, 54, 70, "source", "fast", "estimate", None], rope=[52, 44, 62, "source", "fast",
    "estimate", None], 
# Signals, machines, vehicles
bell_large=[112, 104, 120, "source", "fast", "estimate", None], bell_hand=[90, 80, 98, "source", "fast", "estimate",
    None], bell_bicycle=[84, 76, 92, "source", "fast", "estimate", None], ship_horn=[128, 118, 138, "source", "fast",
    "estimate", None], tram=[78, 70, 86, "listener", "fast", "estimate", None], factory=[84, 78, 92, "listener", "mean",
    "estimate", None], machine_room=[58, 50, 66, "listener", "mean", "estimate", None], hum=[40, 34, 46, "source",
    "mean", "estimate", None], clock_tick=[36, 28, 44, "source", "fast", "estimate", None], clock_strike=[64, 56, 72,
    "source", "fast", "estimate", None], car_pass=[70, 62, 78, "listener", "fast", "converted",
    "navigator"], boat_engine=[66, 58, 74, "listener", "mean", "estimate", None], train_far=[52, 42, 60, "listener",
    "mean", "estimate", None], 
# Weather, water, fire
wind_light=[32, 24, 40, "listener", "mean", "measured", "navigator"], wind_steady=[46, 38, 56, "listener", "mean",
    "estimate", None], wind_strong=[62, 54, 72, "listener", "mean", "measured", "navigator"], leaves=[38, 20, 48,
    "listener", "mean", "measured", "navigator"], canvas_flap=[72, 62, 82, "source", "fast", "estimate",
    None], rain_light=[42, 38, 50, "listener", "mean", "measured", "navigator"], rain_moderate=[50, 45, 58, "listener",
    "mean", "measured", "navigator"], rain_heavy=[68, 60, 80, "listener", "mean", "estimate", None], thunder_near=[112,
    105, 120, "listener", "fast", "measured", "navigator"], thunder_middle=[90, 80, 100, "listener", "fast", "estimate",
    None], thunder_far=[66, 55, 76, "listener", "fast", "estimate", None], snow_hush=[24, 16, 32, "listener", "mean",
    "estimate", None], water_drip=[46, 38, 56, "source", "fast", "estimate", None], water_lapping=[46, 38, 54,
    "listener", "mean", "estimate", None], water_run=[54, 46, 62, "source", "mean", "estimate", None], river=[58, 50,
    68, "listener", "mean", "estimate", None], waves_small=[56, 48, 64, "listener", "mean", "estimate", None], surf=[70,
    64, 80, "listener", "mean", "measured", "navigator"], surf_far=[44, 36, 52, "listener", "mean", "estimate",
    None], splash=[70, 60, 80, "source", "fast", "converted", "navigator"], splash_small=[56, 48, 64, "source", "fast",
    "estimate", None], fire=[60, 50, 67, "source", "mean", "converted", "navigator"], fire_small=[42, 34, 50, "source",
    "mean", "estimate", None], fire_pop=[70, 60, 80, "source", "fast", "estimate", None], 
# Cracking and breaking
crack_small=[58, 50, 66, "source", "fast", "converted", "navigator"], crack_large=[84, 74, 94, "source", "fast",
    "estimate", None], creak=[52, 42, 62, "source", "fast", "estimate", None], break_brittle=[88, 78, 98, "source",
    "fast", "estimate", None], crumble=[50, 42, 60, "source", "fast", "estimate", None], ice_deep=[80, 70, 95,
    "listener", "fast", "estimate", None], rope_snap=[94, 84, 104, "source", "fast", "estimate", None], rock_fall=[80,
    70, 95, "listener", "fast", "estimate", None], 
# Rooms and places, at the listener
room_quiet=[32, 26, 40, "listener", "mean", "measured", "navigator"], room_lived=[42, 36, 50, "listener", "mean",
    "measured", "navigator"], place_quiet=[42, 35, 50, "listener", "mean", "estimate", None], street_quiet=[50, 44, 58,
    "listener", "mean", "estimate", None], street_city=[62, 55, 70, "listener", "mean", "measured", "navigator"])

SOUND_LEVELS = freeze_data(from_entries([[id, freeze_data(Obj(id=id, ref=ref, low=low, high=high, at=at,
    measure=measure, basis=basis, source=source))] for id, (ref, low, high, at, measure, basis, source,
    *_) in entries(C)]))

# The gain law. `anchorDb`, normal speech about 1 m away, plays at `anchorLufs`. A sound 10 dB
# below the anchor plays 6 dB below it, and one 10 dB above plays 4 dB above. Order never changes.
# Nothing audible in the scene is pulled lower than `floorDb` under the anchor.
GAIN_LAW = freeze_data(Obj(anchorDb=58, anchorLufs=-20, below=0.6, above=0.4, floorDb=-24, audibleDb=15,
    maxTruePeakDbtp=-3))

def levelClass(id):
    if not has_own(SOUND_LEVELS, id):
        raise RangeError(f"levelClass: unknown level class \"{text(id)}\" (see SOUND_LEVELS)")
    return SOUND_LEVELS[id]

def levelAtListener(id, opts=undefined):
    """Level of a sound at the listener, dB(A). `offsetDb` moves it inside the class range, for an old
    dog or a hard kick. `obstructionDb` is what walls, doors, or corners take away.
    """
    distance, offsetDb, obstructionDb = fields(opts, distance=1, offsetDb=0, obstructionDb=0)
    c = levelClass(id)
    if not distance > 0 or not is_finite(distance):
        raise RangeError(f"levelAtListener: distance must be positive (got {text(distance)})")
    if not obstructionDb >= 0 or not is_finite(offsetDb):
        raise RangeError("levelAtListener: obstructionDb must be 0 or more and offsetDb finite")
    # Inside 0.3 m the source is no longer a point, so the level stops rising.
    return c.ref + offsetDb - (20 * math.log10(max(0.3, distance)) if c.at == "source" else 0) - obstructionDb

def playbackLufs(levelDb, law=undefined):
    """Playback loudness in LUFS for a level at the listener, after the documented compression."""
    if law is undefined:
        law = GAIN_LAW
    if not is_finite(levelDb):
        raise RangeError(f"playbackLufs: levelDb must be finite (got {text(levelDb)})")
    d = levelDb - law.anchorDb
    return law.anchorLufs + (law.above * d if d >= 0 else max(law.floorDb, law.below * d))

def clipGain(id, clip, options=undefined, law=undefined):
    """Gain in dB for one clip. `clip` holds `loudness`, measured the way the class asks for ('fast' or
    'mean', K-weighted), and optionally `truePeak`. When the gain would push the peak past the
    ceiling, `limitDb` says how much a limiter must take off; the gain itself is not reduced, so the
    balance stays right.
    """
    if options is undefined:
        options = Obj()
    if law is undefined:
        law = GAIN_LAW
    if not is_finite(get(clip, "loudness")):
        raise RangeError("clipGain: clip.loudness must be a finite LUFS value")
    levelDb = levelAtListener(id, options)
    lufs = playbackLufs(levelDb, law)
    gainDb = lufs - clip.loudness
    peak = clip.truePeak + gainDb if is_finite(clip.truePeak) else None
    return Obj(levelDb=levelDb, lufs=lufs, gainDb=gainDb, audible=levelDb >= law.audibleDb, truePeak=peak,
        limitDb=0 if peak is None else max(0, peak - law.maxTruePeakDbtp))

