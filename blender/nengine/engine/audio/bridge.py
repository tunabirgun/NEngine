# SPDX-License-Identifier: MIT
# Translated from src/audio/bridge.js. Do not edit.
"""NEngine Sound Bridge: From Engine State to Sound Cues

Reads plain data the engine already exports (settings, weather tracks, walk, stick, typing and
burn plans, water, fire and vessel info) and returns plain cues. It creates no scene objects and
needs no Three.js.

A cue: `{ id, sound, file, level, start, duration, loop, position, offsetDb }`
  sound     key of `SOUND_CATALOG`            file      recording to play, from `pickTake`
  level     class of `levels.js`              offsetDb  change inside the class
  start     seconds                           position  metres, or null for beds

Offsets that follow wind, rain, or effort are stated working rules, not measurements.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Set, at as js_at, default, div, entries, every, fields, fixed, flat,
    freeze_data, from_end, get, has_own, is_finite, is_object, join, keys as js_keys, length, map_with, merge, nil,
    number, set_missing, slice_of, sort, text, truthy, undefined)
from .sound_catalog import getSound, pickTake, querySounds, soundFileKeys
from .levels import levelClass

def clamp(v, lo=undefined, hi=undefined):
    return max(lo, min(hi, v))

def within(level, offsetDb, *_):
    """Moves a sound inside its class: the offset never leaves the class's typical range."""
    c = levelClass(level)
    return clamp(offsetDb, c.low - c.ref, c.high - c.ref)

def makeCue(sound, start, opts=undefined):
    """Builds one cue. `index` chooses the recording, so repeated events do not repeat a file."""
    position, index, seed, offsetDb, duration, id = fields(opts, position=None, index=0, seed=1, offsetDb=0,
        duration=None, id=None)
    s = getSound(sound)
    if not is_finite(start):
        raise RangeError(f"makeCue: start must be a finite time in seconds (got {text(start)})")
    return freeze_data(Obj(id=f"{text(s.key)}@{fixed(start, 3)}" if nil(id) else id, sound=s.key, file=pickTake(s.key,
        index, seed), level=s.level, start=start, duration=s.seconds if nil(duration) else duration, loop=s.loop,
        position=position, offsetDb=within(s.level, offsetDb)))

def sorted_(cues):
    return sort(cues, lambda a, b: got if truthy(got := a.start - b.start) else -1 if a.id < b.id else 1 if a.id > b.id
        else 0)

# ── Settings ────────────────────────────────────────────────────────────────
# Catalog member for every tag the indoor settings list in `acoustics.typicalSources`.
TYPICAL_SOURCES = freeze_data(Obj(water_lap="water_drip_atrium_pool", footsteps_stone="steps_stone_leather_cobble",
    courtyard_ambience="open_place_cloister_garden", distant_street="street_sunny_lane", quill_scratch="writing_quill",
    parchment_turn="paper_parchment_turn", distant_cloister_bell="bell_cloister",
    choral_reverberation="crowd_chant_far", footsteps_echo="steps_stone_church", bronze_door_latch="door_bronze_latch",
    candle_air="room_nave_empty", quill_and_paper="writing_quill", book_pages="paper_page_turn",
    curtain_rustle="cloth_curtain_breeze", distant_piazza_bell="bell_church_distant", brazier_crackle="fire_brazier",
    courtyard_fountain="water_run_courtyard_fountain", manuscript_turn="paper_parchment_turn",
    wooden_lattice_creak="shutter_lattice", shoji_slide="door_shoji", garden_wind="wind_bamboo",
    tea_pour="pour_kettle_bowl", distant_cicada="insects_cicadas", hearth_crackle="fire_hearth",
    porcelain_clink="tea_cup_saucer", conversation_murmur="crowd_cafe_few", crystal_chime="drinkware_clink",
    belt_slap_rhythm="machine_line_shaft", shaft_bearing_hum="machine_line_shaft", steam_hiss="machine_steam",
    metal_bench_tools="metalwork_bench_tools", vinyl_jazz_soft="device_small_vinyl_jazz", glass_clink="drinkware_clink",
    garden_breeze="wind_leaves_courtyard", terrazzo_footsteps="steps_modern_terrazzo",
    cooling_fan_hum="machine_computer_room", crt_flyback_whine="machine_crt_monitor",
    mechanical_keystrokes="keyboard_terminal_1980s", tape_drive_chatter="machine_computer_room",
    fluorescent_ballast="machine_computer_room"))

# Beds and occasional sounds for the outdoor settings, which carry no acoustics data.
OUTDOOR_SOUNDS = freeze_data(Obj(greek_stoa=["wind_breeze_light", "insects_cicadas", "steps_stone_leather_cobble"],
    ottoman_courtyard=["water_run_courtyard_fountain", "birds_town_pigeons_coo", "steps_stone_leather_cobble"],
    medieval_cloister=["open_place_cloister_garden", "bell_cloister", "steps_stone_leather_cobble"],
    zen_garden=["wind_bamboo", "water_run_bamboo_spout", "steps_loose_gravel_boots"],
    gas_lit_street=["street_gaslit_night", "horse_walk_cobbles", "steps_stone_wet_street"],
    desert_ruins=["wind_desert_sand", "rock_pebbles_slide"], steppe_camp=["wind_steppe", "fire_campfire",
    "horse_walk_cobbles"], historic_harbour=["waves_quay_lap", "strain_rope_mooring", "birds_town_gulls_harbour"],
    covered_bazaar=["crowd_bazaar", "metalwork_coppersmith", "shutter_wood_open"], alpine_pass=["wind_pass",
    "steps_loose_snow", "rock_pebbles_slide"]))

def soundsForSetting(setting):
    """Sounds that suit a setting: `{ beds, events, unknown }` as catalog members. Takes an outdoor
    setting key or indoor acoustics data (`userData.info.acoustics`).
    """
    keys = undefined
    unknown = []
    if isinstance(setting, str):
        keys = OUTDOOR_SOUNDS[setting]
        if not keys:
            raise RangeError(f"soundsForSetting: unknown outdoor setting \"{text(setting)}\" (expected {join(js_keys(OUTDOOR_SOUNDS), ", ")}, or indoor acoustics data)")
    else:
        if not isinstance(get(setting, "typicalSources"), list):
            raise RangeError("soundsForSetting: expected acoustics data with typicalSources")
        def fn(tag):
            if has_own(TYPICAL_SOURCES, tag):
                return [TYPICAL_SOURCES[tag]]
            unknown.append(tag)
            return []
        keys = flat([fn(v) for v in setting.typicalSources])
    members = [getSound(v) for v in [*Set(keys)]]
    return Obj(beds=[m for m in members if m.loop], events=[m for m in members if not m.loop], unknown=unknown)

# ── Weather, water, fire ────────────────────────────────────────────────────
def rainBed(rate, opts=undefined):
    """Rain bed for a rate in mm/h, or null when it is dry."""
    opts = default(opts, Obj())
    indoors = opts.indoors
    if indoors is undefined:
        indoors = False
    if not rate > 0.05:
        return None
    key = "rain_window_indoor" if indoors else "rain_cobbles_light" if rate < 2.5 else "rain_leaves" if rate < 15 else "rain_downpour"
    base = 5 if indoors else 1 if rate < 2.5 else 5 if rate < 15 else 40
    # Ten times the rate raises the level by about 10 dB.
    return Obj(sound=key, offsetDb=within(getSound(key).level, 10 * math.log10(rate / base)))

def windBed(speed, opts=undefined):
    """Wind bed for a speed in m/s, or null in still air. `cover` is what the wind moves through."""
    cover, indoors = fields(opts, cover="open", indoors=False)
    if not speed > 0.5:
        return None
    outside = Obj(open="wind_steppe", street="wind_pass", pines="wind_pines", leaves="wind_leaves_courtyard",
        grass="wind_grass_dry", bamboo="wind_bamboo", sand="wind_desert_sand", snow="wind_winter_snow",
        rock="wind_pass")
    if not has_own(outside, cover):
        raise RangeError(f"windBed: unknown cover \"{text(cover)}\" (expected {join(js_keys(outside), ", ")})")
    key = ("wind_indoors_storm" if speed > 9
        else "wind_indoors_window_gap") if indoors else "wind_breeze_light" if speed < 2 and cover == "open" else outside[cover]
    # Doubling the speed raises wind noise by about 15 dB; each class limits how far that goes.
    return Obj(sound=key, offsetDb=within(getSound(key).level, 50 * math.log10(speed / (7 if indoors else 1.5
        if speed < 2 else 5))))

def thunderSound(distance):
    """Thunder by distance in metres."""
    return "thunder_near" if distance < 1000 else "thunder_middle" if distance < 4000 else "thunder_far"

def cuesFromWeather(track, opts=undefined):
    """Cues from `exportWeatherTrack`: gusts, thunder, and fire pops at their times, and rain and wind
    beds with their level over time (`curve`, `[seconds, offsetDb]`). `fires` gives the position of
    each fire in the track.
    """
    cover, indoors, fires, seed = fields(opts, cover="open", indoors=False, fires=[], seed=undefined)
    if seed is undefined:
        seed = default(get(track, "seed"), 1)
    if get(track, "schema") != "nengine.weather-track/1":
        raise RangeError("cuesFromWeather: expected a track from exportWeatherTrack")
    fps, start, end, states, events = track.fps, track.start, track.end, track.states, track.events
    t0 = div(start, fps)
    cues = []
    count = Obj()
    def next_(k=undefined, *_):
        count[k] = default(js_at(count, k), -1) + 1
        return count[k]
    for e in events:
        at = e.time - t0
        if e.type == "gust" and not indoors:
            cues.append(makeCue("gust_trees", max(0, at - 2), Obj(index=next_("gust"), seed=seed,
                offsetDb=20 * math.log10(max(0.2, e.peakSpeed / 9)))))
        elif e.type == "thunder":
            key = thunderSound(e.distance)
            ref = Obj(thunder_near=600, thunder_middle=2000, thunder_far=7000)[key]
            cues.append(makeCue(key, at, Obj(index=next_(key), seed=seed, offsetDb=20 * math.log10(ref / max(50,
                e.distance)) - (15 if indoors else 0))))
        elif e.type == "fire_pop":
            cues.append(makeCue("fire_event_pop", at, Obj(index=next_("pop"), seed=seed, position=default(js_at(fires,
                e.fire), None), offsetDb=20 * math.log10(e.strength / 0.6))))
    beds = Obj()
    for s in states:
        t = div(s.frame, fps) - t0
        for bed in [rainBed(s.rain, Obj(indoors=indoors)), windBed(s.windSpeed if nil(s.windLocal) else s.windLocal,
                Obj(cover=cover, indoors=indoors))]:
            if bed:
                set_missing(beds, bed.sound, lambda: []).append([number(fixed(t, 3)), number(fixed(bed.offsetDb, 2))])
    for key, curve in entries(beds):
        from_ = curve[0][0]
        loudest = max([p[1] for p in curve], default=-math.inf)
        cues.append(freeze_data(merge(makeCue(key, from_, Obj(offsetDb=loudest, duration=max(div(1, fps),
            from_end(curve, -1)[0] - from_), seed=seed)), curve=freeze_data(curve))))
    return sorted_(cues)

CLASS_BY_WATER = freeze_data(Obj(open_water="waves_quay_lap", shore="waves_pebbles_small", river="water_run_brook",
    fountain_water="water_run_courtyard_fountain", drips="water_drip_eaves"))

def waterBed(info, opts=undefined):
    """Bed for a water element's `userData.info` (`createOpenWater`, `createShore`, `createRiver`,
    `createFountainWater`, `createDrips`). `bed` is 'sand' or 'pebbles' for a shore.
    """
    opts = default(opts, Obj())
    bed = opts.bed
    if bed is undefined:
        bed = "pebbles"
    if not has_own(CLASS_BY_WATER, get(info, "kind")):
        raise RangeError(f"waterBed: unknown water kind \"{text(get(info, "kind"))}\" (expected {join(js_keys(CLASS_BY_WATER), ", ")})")
    sound = CLASS_BY_WATER[info.kind]
    offsetDb = 0
    if info.kind == "shore":
        large = info.runup > 4
        sound = "waves_surf_heavy" if large else "waves_sand_wash" if bed == "sand" else sound
        offsetDb = 12 * math.log10(max(0.1, info.runup / (8 if large else 2)))
    elif info.kind == "river":
        if info.width > 6:
            sound = "water_run_river"
        offsetDb = 30 * math.log10(max(0.1, info.speed / 0.8))
    elif info.kind == "open_water" and is_finite(info.speed):
        offsetDb = 30 * math.log10(max(0.1, info.speed / 4))
    return Obj(sound=sound, offsetDb=within(getSound(sound).level, offsetDb))

FIRE_BED = freeze_data(Obj(hearth="fire_hearth", campfire="fire_campfire", bonfire="fire_campfire",
    brazier="fire_brazier", torch="fire_campfire", stove="fire_stove"))

def fireBed(kind, opts=undefined):
    """Bed for a fire by kind, louder with its heat release."""
    opts = default(opts, Obj())
    heatReleaseKw = opts.heatReleaseKw
    if heatReleaseKw is undefined:
        heatReleaseKw = 32
    if not has_own(FIRE_BED, kind):
        raise RangeError(f"fireBed: unknown fire \"{text(kind)}\" (expected {join(js_keys(FIRE_BED), ", ")})")
    return Obj(sound=FIRE_BED[kind], offsetDb=within(getSound(FIRE_BED[kind]).level, 10 * math.log10(max(0.05,
        heatReleaseKw / 32))))

def pourSound(opts=undefined):
    """Sound of filling a vessel. `material` is a catalog material ('glass', 'clay', 'metal',
    'ceramic'), `hot` picks tea over water, and `fluid` 'wine' picks the wine glass.
    """
    material, capacity, hot, fluid = fields(opts, material="glass", capacity=0.25, hot=False, fluid="water")
    if fluid == "wine":
        return getSound("pour_wine_glass")
    if hot and material == "glass":
        return getSound("pour_tea_glass")
    size = "large" if capacity > 0.8 else "medium" if capacity > 0.2 else "small"
    all_ = [m for m in querySounds(Obj(family="pour")) if m.material == material]
    if not len(all_):
        raise RangeError(f"pourSound: no pour for material \"{text(material)}\" (expected glass, clay, metal, ceramic)")
    return js_at(all_, 0) if nil(got := next((m for m in all_ if m.size == size), undefined)) else got

def fillPitch(opts):
    """Pitch of the air column left in a vessel being filled, Hz: a quarter wave with end correction."""
    height, radius, fill = opts.height, opts.radius, opts.fill
    if not height > 0 or not radius > 0 or not (fill >= 0 and fill <= 1):
        raise RangeError("fillPitch: height and radius must be positive metres and fill within 0..1")
    return div(343, 4 * (height * (1 - fill) + 0.61 * radius))

# ── Bodies and hands ────────────────────────────────────────────────────────
STEP_SOUND = freeze_data(Obj(stone="steps_stone_leather_cobble", cobble="steps_stone_leather_cobble",
    marble="steps_stone_heels_marble", terrazzo="steps_modern_terrazzo", wood="steps_wood_leather_boards",
    gravel="steps_loose_gravel_boots", snow="steps_loose_snow", tatami="steps_soft_tatami",
    wet_stone="steps_stone_wet_street", asphalt="steps_modern_sneakers_asphalt"))

def stepSound(surface, caller):
    if not has_own(STEP_SOUND, surface):
        raise RangeError(f"{text(caller)}: unknown surface \"{text(surface)}\" (expected {join(js_keys(STEP_SOUND), ", ")})")
    return STEP_SOUND[surface]

# Small fixed step-to-step variation in dB, shared by `cuesFromWalk` and `cuesFromLandings`.
def stepVariationDb(index, seed):
    return 1.5 * math.sin(2.4 * index + seed)

def makeStepCue(sound, start, opts):
    position, id, index, seed, offsetDb, foot = opts.position, opts.id, opts.index, opts.seed, opts.offsetDb, opts.foot
    single = getSound(sound).takes > 1
    return freeze_data(merge(makeCue(sound, start, Obj(index=index, position=position, id=id, duration=0.35, seed=seed,
        offsetDb=offsetDb)), loop=False, slice=not single, variant=index, foot=foot))

def cuesFromWalk(plan, opts=undefined):
    """One cue per footfall of a `planWalk` plan. Most step clips hold several steps, so their cues carry
    `slice: true`: a mixer cuts one step from the file and `variant` says which. Members recorded as
    single steps rotate through their recordings instead. For stairs, work, turns or softer short
    steps, use `readLandings` with `cuesFromLandings`.
    """
    fps, surface, seed, effortDb = fields(opts, fps=60, surface="stone", seed=1, effortDb=0)
    if not isinstance(get(plan, "windows"), list) or not isinstance(get(plan, "footholds"), list):
        raise RangeError("cuesFromWalk: expected a plan from planWalk")
    sound = stepSound(surface, "cuesFromWalk")
    return [makeStepCue(sound, div(strike, fps), Obj(index=i, position=[*plan.footholds[i].pos], id=f"step.{text(i)}",
        seed=seed, 
# Small fixed differences between steps, and a quieter last step.
offsetDb=effortDb + stepVariationDb(i, seed) - (3 if i >= length(plan.windows) - 1
    else 0), foot=plan.footholds[i].foot)) for i, (_, strike, *_) in enumerate(plan.windows)]

# Downward sole speed in m/s at which a vertical impact reaches full stride strength (0 dB);
# calm steps/climbs sit at 0.00-0.38 m/s while fast stamps and jumps hit 1.8-4.0 m/s.
FULL_SPEED_MPS = 1.5
# Extra loudness above `FULL_SPEED_MPS` (2 dB per m/s, capped at +2 dB) so stamps and jumps stand
# out above walks and climbs while staying inside the level class ceiling.
IMPACT_SLOPE_DB = 2
MAX_IMPACT_DB = 2

def cuesFromLandings(landings, opts=undefined):
    """One cue per footfall from `readLandings()` or a planner's `landings` list (`{ t, foot, position, way }`;
    `lift`, `speed`, and `who` may be omitted). Short steps land softer: with `speed` (downward sole
    speed in m/s over the last 0.05 s), `share = min(1, max(way / full, speed / 1.5))` plus up to
    `+2 dB` above `1.5 m/s` (still clamped to the level class); without `speed` (planner lists),
    `share = min(1, max(way, lift) / full)`. Defaults `-7` dB and `0.5` m are working values from
    listened mixes: 0 dB at a 0.5 m stride or 1.5 m/s impact, -4.2 dB at a 20 cm low step, -5.6 dB
    at 10 cm. `surfaceAt(position)` picks the surface per step and wins over `surface`.

    Cue IDs are `${prefix}.${who}.${n}` starting at 0 per person in each call (default `prefix = 'step'`);
    pass a distinct `prefix` or combine landings into one call when merging multiple calls into one mix.
    """
    surface, surfaceAt, seed, effortDb, full, softest, prefix = fields(opts, surface="stone", surfaceAt=None, seed=1,
        effortDb=0, full=0.5, softest=-7, prefix="step")
    list_ = landings if isinstance(landings, list) else get(landings, "landings")
    if not isinstance(list_, list):
        raise RangeError("cuesFromLandings: expected a landings list or an object with a landings list")
    if not nil(surfaceAt) and not callable(surfaceAt):
        raise JsTypeError("cuesFromLandings: surfaceAt must be a function or null")
    if not is_finite(seed):
        raise RangeError(f"cuesFromLandings: seed must be finite (got {text(seed)})")
    if not is_finite(effortDb):
        raise RangeError(f"cuesFromLandings: effortDb must be finite (got {text(effortDb)})")
    if not is_finite(full) or not full > 0:
        raise RangeError(f"cuesFromLandings: full must be positive metres (got {text(full)})")
    if not is_finite(softest) or softest > 0:
        raise RangeError(f"cuesFromLandings: softest must be <= 0 dB (got {text(softest)})")
    if not isinstance(prefix, str) or not len(prefix.strip()):
        raise RangeError("cuesFromLandings: prefix must be a non-empty string")
    defaultSound = None if surfaceAt else stepSound(surface, "cuesFromLandings")

    def fn(l, idx):
        if not l or not is_object(l):
            raise RangeError(f"cuesFromLandings: landing {text(idx)} must be an object")
        if not is_finite(l.t):
            raise RangeError(f"cuesFromLandings: landing {text(idx)} has invalid t ({text(l.t)})")
        way = l.way
        lift = default(l.lift, 0)
        speed = None if nil(l.speed) else l.speed
        if not is_finite(way) or way < 0:
            raise RangeError(f"cuesFromLandings: landing {text(idx)} has invalid way ({text(way)})")
        if not is_finite(lift) or lift < 0:
            raise RangeError(f"cuesFromLandings: landing {text(idx)} has invalid lift ({text(lift)})")
        if speed is not None and (not is_finite(speed) or speed < 0):
            raise RangeError(f"cuesFromLandings: landing {text(idx)} has invalid speed ({text(l.speed)})")
        pos = None
        if not nil(l.position):
            if not isinstance(l.position, list) or length(l.position) < 3 or not every(slice_of(l.position, 0, 3),
                    is_finite):
                raise RangeError(f"cuesFromLandings: landing {text(idx)} has invalid position")
            pos = [l.position[0], l.position[1], l.position[2]]
        who = text(l.who) if not nil(l.who) and text(l.who) != "" else "figure"
        return Obj(t=l.t, foot=default(l.foot, None), pos=pos, way=way, lift=lift, speed=speed, who=who, idx=idx)
    ordered = sort(map_with(list_, fn), lambda a, b: got if truthy(got := a.t - b.t) else a.idx - b.idx)

    whoCount = Obj()
    soundCount = Obj()
    def next_(map=undefined, key=undefined):
        map[key] = default(js_at(map, key), -1) + 1
        return map[key]

    def fn_2(l):
        sound = stepSound(surfaceAt([*l.pos] if truthy(l.pos) else None),
            "cuesFromLandings") if surfaceAt else defaultSound
        n = next_(whoCount, l.who)
        index = next_(soundCount, sound)
        share = min(1, div(max(l.way, l.lift), full)) if nil(l.speed) else min(1, max(div(l.way, full),
            l.speed / FULL_SPEED_MPS))
        impactDb = min(MAX_IMPACT_DB, IMPACT_SLOPE_DB * (l.speed
            - FULL_SPEED_MPS)) if not nil(l.speed) and l.speed > FULL_SPEED_MPS else 0
        strengthDb = softest * (1 - share) + impactDb
        return makeStepCue(sound, l.t, Obj(index=index, position=l.pos, id=f"{prefix}.{text(l.who)}.{text(n)}",
            seed=seed, offsetDb=effortDb + strengthDb + stepVariationDb(index, seed), foot=l.foot))
    return [fn_2(v) for v in ordered]

def cuesFromStick(plan, opts=undefined):
    """One cue per plant of a stick walk (`planStickWalk`), beside the footfall cues."""
    fps, floor, seed = fields(opts, fps=undefined, floor="stone", seed=1)
    if fps is undefined:
        fps = default(get(plan, "fps"), 60)
    if not isinstance(get(plan, "plants"), list):
        raise RangeError("cuesFromStick: expected a plan from planStickWalk")
    key = js_at(Obj(stone="cane_walk_stone", wood="cane_tap_wood", tile="cane_rubber_tile"), floor)
    if not key:
        raise RangeError(f"cuesFromStick: unknown floor \"{text(floor)}\" (expected stone, wood, tile)")
    return [freeze_data(merge(makeCue(key, div(p["from"], fps), Obj(position=[*p.tip], id=f"cane.{text(i)}",
        duration=0.3, seed=seed)), slice=True, variant=i)) for i, p in enumerate([p for p in plan.plants
        if is_finite(p["from"])])]

def cuesFromTyping(plan, opts=undefined):
    """Key presses and carriage returns of a `planTyping` plan, at the bottom of each stroke."""
    position, seed = fields(opts, position=None, seed=1)
    if not isinstance(get(plan, "events"), list):
        raise RangeError("cuesFromTyping: expected a plan from planTyping")
    key = "typewriter_steady" if get(plan, "isTypewriter") else "keyboard_terminal_1980s"
    return [makeCue("typewriter_carriage", e.tLever, Obj(position=position, id=f"return.{text(i)}",
        seed=seed)) if e.kind == "return" else freeze_data(merge(makeCue(key, e.tDown, Obj(position=position,
        id=f"key.{text(i)}", duration=0.12, seed=seed, offsetDb=2 if e.char == " " else 1.5 * math.sin(1.7 * i))),
        loop=False, slice=True, variant=i)) for i, e in enumerate(plan.events)]

def cuesFromBurn(plan, opts=undefined):
    """Match and draws from a `planBurn` plan. Stubbing out has no cue: no convincing sound for it exists yet."""
    article, position, seed = fields(opts, article="cigar", position=None, seed=1)
    if not isinstance(get(plan, "draws"), list) or not isinstance(get(plan, "lights"), list):
        raise RangeError("cuesFromBurn: expected a plan from planBurn")
    draw = "pipe_puffs" if article == "pipe" else "cigar_draw"
    return sorted_([*[makeCue("match_strike", e.t - 0.6, Obj(position=position, index=i, seed=seed)) for i,
        e in enumerate(plan.lights)], *[makeCue(draw, e.t, Obj(position=position, index=i, seed=seed,
        duration=e.duration)) for i, e in enumerate(plan.draws)]])

def filesNeeded(cues):
    """Every recording a list of cues needs, once each, for generation or preloading."""
    return sort([*Set(flat([soundFileKeys(c.sound) if c.loop else [c.file] for c in cues]))])

