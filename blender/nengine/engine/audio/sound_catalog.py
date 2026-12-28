# SPDX-License-Identifier: MIT
# Translated from src/audio/sound_catalog.js. Do not edit.
"""NEngine Sound Catalog: Descriptions and Prompts for Families of Sounds

No sound is included, linked, or offered here. Each member describes a sound and gives a prompt,
so that users can record or generate it themselves under their own account and its terms.

A family is one kind of sound (waves, a dog's bark, leather soles on cobbles). Its members
differ on purpose in material, size, distance, room, or intensity, and those differences are
stored as fields, so a scene can ask for a small, near wave on pebbles. The catalog holds text
and numbers only. Audio files, voice IDs, and keys stay outside the engine.

Fields of a member:
  use        'event' a single short sound, 'takes' a short sound with several recordings for
             repetition, 'loop' a bed that may wrap around a loop
  takes      number of recordings; `soundFileKeys` lists their names
  seconds    requested length
  material, size, distance, room, intensity
             what differs inside the family; `material` and `room` are null when they do not apply
  space      'indoor' | 'outdoor' | 'any'
  era        `[from, to]` in years, null for open ends
  texture    'tonal' | 'impact' | 'noise' | 'mixed', what the sound is mostly made of
  level      class in `levels.js` that sets how loud the sound is in the real world
  prompt     text for the generator: action, setting, and distance. Exact counts are avoided
             because the generator does not always follow them. null: supply the file yourself
  quality    'preferred' | 'accepted' | 'unheard' | 'retired', from one listener; see `HEARD`
  usage      rules a scene must follow with this sound, or null
"""
import math
from ..js import (Obj, RangeError, Set, at, default, fields, freeze_data, from_entries, has_own, includes, irange,
    is_integer, join, keys as js_keys, map_with, rem, sort, take, text, truthy, undefined, values)
FAMILY = Obj()
MEMBER = Obj()

# What a sound is made of, which decides how the audit reads it. Hiss is a defect in a pigeon and
# the whole point of wind in leaves.
TEXTURE_OF = freeze_data(Obj(animals="tonal", signals="tonal", people="tonal", balls="impact", footsteps="impact",
    openings="impact", canes="impact", craft="impact", cracks="impact", devices="impact", kitchen="impact",
    smoking="impact", writing="noise", weather="noise", wind="noise", water="noise", liquid="noise", fire="noise",
    thunder="noise", crowds="mixed", places="mixed", machines="mixed"))

# What one listener said about recordings made from these prompts. Another recording of the same
# prompt may turn out differently. Members named nowhere have not been judged.
HEARD = freeze_data(Obj(
# every recording sounded like the real thing
preferred=Set(["barber_razor_strop", "bell_bicycle", "bell_cloister", "bell_tram", "birds_song_sparrows_morning",
    "birds_town_crows", "birds_town_gulls_harbour", "birds_town_pigeons_coo", "cane_rubber_tile", "cane_tap_wood",
    "cane_walk_stone", "cat_meow_behind_door", "cat_meow_friendly", "cat_meow_raspy", "cat_purr_blanket",
    "cat_purr_sleepy", "cat_quarrel_night", "cigar_draw", "clock_mantel_strike", "cloth_curtain_breeze",
    "cloth_curtain_draw", "cloth_drawer", "coffee_hand_mill", "cooking_knife_board", "cooking_pan_sizzle",
    "crack_ice_glacier", "crack_wood_branch", "crack_wood_twig", "crowd_applause_small", "device_small_phone_vibrate",
    "device_small_vinyl_jazz", "dog_bark_gate", "dog_bark_woof", "dog_body_claws_boards", "dog_breath_sigh",
    "dog_breath_whine", "door_bronze_latch", "door_interior", "door_iron_gate", "door_key_lock", "door_knock",
    "door_shoji", "door_shop_bell", "door_wood_latch", "drinkware_clink", "drinkware_cork", "farm_rooster",
    "fire_campfire", "fire_event_embers_settle", "fire_event_log_split", "fire_event_pop", "fire_hearth", "fire_stove",
    "football_drop_settle", "football_kick_cobble", "football_wall_return", "heavy_ball_billiards",
    "horse_walk_cobbles", "insects_crickets_dusk", "keyboard_laptop", "keyboard_terminal_1980s", "lighter_petrol",
    "liquid_handled_boil", "liquid_handled_bucket_slosh", "liquid_handled_simmer", "liquid_handled_splash_large",
    "liquid_handled_splash_small", "machine_line_shaft", "match_strike", "metalwork_anvil", "metalwork_bench_tools",
    "metalwork_coppersmith", "open_place_cloister_garden", "paper_book_close", "paper_newspaper", "paper_page_turn",
    "paper_parchment_turn", "person_whistle", "pipe_puffs", "pour_clay_jug", "pour_kettle_bowl", "pour_metal_basin",
    "pour_tea_glass", "pour_well_bucket", "pour_wine_glass", "rain_cobbles_light", "rain_downpour", "rain_leaves",
    "rain_tent", "rain_window_indoor", "rock_fall", "rock_pebbles_slide", "rock_slab", "room_scriptorium",
    "room_workshop", "shutter_lattice", "shutter_metal_up", "shutter_wood_open", "small_ball_marbles",
    "small_ball_pingpong_drop", "small_ball_steel_bearing", "steps_loose_gravel_boots", "steps_loose_snow",
    "steps_modern_sneakers_asphalt", "steps_stone_church", "steps_stone_heels_marble", "steps_stone_wet_street",
    "steps_wood_leather_boards", "steps_wood_stairs_up", "strain_rope_mooring", "strain_rope_snap",
    "street_city_modern", "street_sunny_lane", "street_work_broom", "street_work_handcart", "table_game_chess",
    "table_game_tiles", "tea_cup_saucer", "tea_glass_stir", "tea_tray", "telephone_bell_ring", "telephone_rotary_dial",
    "textile_loom", "thunder_middle", "thunder_near", "typewriter_carriage", "typewriter_hesitant", "typewriter_steady",
    "vehicle_modern_pass", "water_drip_eaves", "water_run_brook", "water_run_courtyard_fountain", "waves_pebbles_small",
    "wind_awning_flap", "wind_indoors_chimney", "wind_indoors_window_rattle", "wind_pass", "wind_sail",
    "window_casement", "woodwork_hand_saw", "woodwork_stone_chisel", "writing_chalk", "writing_pen_page",
    "writing_quill", "writing_reed_pen"]), accepted=Set(["barber_scissors", "basketball_court", "bell_church_distant",
    "bird_owl_tawny", "birds_song_swallows", "birds_town_pigeons_takeoff", "break_brittle_ceramic",
    "break_brittle_clay_dry", "break_brittle_glass", "cat_kitten_mew", "cat_meow_demanding", "cat_meow_short",
    "cat_trill_greeting", "cigar_cut", "clock_study_tick", "coffee_copper_pot", "crack_food_bread_crust",
    "crack_food_walnut", "crack_ice_pond", "crack_wood_beam", "crack_wood_floorboard", "crowd_bazaar", "crowd_cafe_few",
    "crowd_chant_far", "crowd_teahouse", "device_small_oud_radio", "dog_bark_distant", "dog_bark_puppy",
    "dog_bark_terrier", "fire_brazier", "football_dribble_stone", "football_trap", "gust_trees", "horn_ferry",
    "insects_cicadas", "liquid_handled_kettle", "liquid_handled_sip", "liquid_handled_spill_stone",
    "liquid_handled_stir_cup", "machine_computer_room", "machine_crt_monitor", "machine_steam", "person_cough",
    "person_hum_woman", "person_laugh_children", "person_laugh_old_man", "pour_water_glass", "room_nave_empty",
    "small_ball_pingpong_rally", "steps_modern_terrazzo", "steps_soft_tatami", "steps_stone_kids_run",
    "steps_stone_leather_cobble", "steps_stone_shuffle_old", "steps_wood_barefoot", "strain_leather",
    "strain_pulley_squeak", "strain_rope_creak", "street_gaslit_night", "street_work_chair_scrape",
    "street_work_pulley_basket", "table_game_backgammon", "table_game_checker_slap", "table_game_dice_throw",
    "water_drip_atrium_pool", "water_drip_basin_single", "water_run_bamboo_spout", "water_run_gutter",
    "water_run_river", "water_run_underwater", "water_run_wall_spout", "wave_break_pebbles_one", "waves_cliff_far",
    "waves_hull_slap", "waves_quay_boats", "waves_quay_lap", "waves_surf_heavy", "wind_bamboo", "wind_desert_sand",
    "wind_indoors_storm", "wind_indoors_window_gap", "wind_leaves_courtyard", "wind_pines", "woodwork_cobbler",
    "writing_stylus_wax"]), 
# rejected; left out of queries until a recording made another way has been accepted
retired=Set(["cat_meow_question", "cigar_stub", "crowd_salon", "door_church_oak", "match_shake_out", "open_place_stoa",
    "person_call_far", "person_sigh", "snowfall_hush", "table_game_checker_slide", "water_drip_cave", "water_run_oars",
    "wind_street_gusts"])))

def qualityOf(key):
    return default(next((q for q in js_keys(HEARD) if HEARD[q].has(key)), undefined), "unheard")

SOUND_FIELDS = freeze_data(Obj(use=freeze_data(["event", "takes", "loop"]), size=freeze_data(["small", "medium",
    "large"]), distance=freeze_data(["near", "middle", "far"]), intensity=freeze_data(["soft", "medium", "strong"]),
    space=freeze_data(["indoor", "outdoor", "any"]), quality=freeze_data(["preferred", "accepted", "unheard",
    "retired"])))

# Close voices in a crowd come out as invented words, or as English.
LAYER_VOICES = "Layer quiet lines by real or designed voices in the language of the scene, blurred by distance and room. A sound generator invents speech here."

# A listener could not name these alone, but knew them at once in their sequence.
IN_SEQUENCE = "Use it only in a sequence, each one placed on a visible move."
# Heard alone, these passed for a gate, a cart, or a latch.
NEEDS_PICTURE = "Needs the picture: heard alone it passes for a rusty gate, a cart, or a latch."

def family(id, category, opts, members):
    group, space, era, level, texture, loop, tags = fields(opts, group=None, space="any", era=[None, None], level=None,
        texture=undefined, loop=False, tags=[])
    if texture is undefined:
        texture = TEXTURE_OF[category]
    def fn(item):
        suffix, seconds, prompt, o = take(item, 4)
        if o is undefined:
            o = Obj()
        key = f"{text(id)}_{text(suffix)}"
        wraps = default(o.loop, loop)
        takes = default(o.takes, 1)
        MEMBER[key] = freeze_data(Obj(key=key, family=id, category=category, group=group, quality=qualityOf(key),
            use="loop" if wraps else "takes" if takes > 1 else "event", takes=takes, seconds=seconds,
            material=default(o.material, None), size=default(o.size, "medium"), distance=default(o.distance, "near"),
            room=default(o.room, None), intensity=default(o.intensity, "medium"), space=default(o.space, space),
            era=freeze_data([*era]), texture=default(o.texture, texture), level=default(o.level, level), loop=wraps,
            prompt=prompt, usage=default(o.usage, None)))
        return key
    keys = [fn(v) for v in members]
    FAMILY[id] = freeze_data(Obj(id=id, category=category, group=group, era=freeze_data([*era]),
        tags=freeze_data([*tags]), members=freeze_data(keys)))

# ── Animals ─────────────────────────────────────────────────────────────────
family("cat_purr", "animals", Obj(texture="noise", level="cat_purr", loop=True, tags=["cat"]), [["sleepy", 8,
    "A cat lying on a lap and purring, warm and close, each breath in and out audible, quiet room"], ["blanket", 10,
    "A cat curled on a wool blanket purring steadily, very close, slow breaths in and out, quiet room"]])
family("cat_meow", "animals", Obj(level="cat_meow", tags=["cat"]), [["friendly", 3,
    "A calm house cat greets someone with a short soft meow, relaxed and friendly, close, quiet yard"], ["demanding", 3,
    "A hungry cat meowing short and insistent at a kitchen doorway, indoors"], ["question", 2.5,
    "A young cat giving one long rising meow, like a question, in a quiet courtyard"], ["short", 1.5,
    "Short friendly cat trill, a real cat greeting its owner at the door", Obj(takes=3)], ["raspy", 3,
    "An old street cat with a raspy broken meow, close, outdoors"], ["behind_door", 4,
    "A cat meowing from behind a closed wooden door, muffled, with a light scratch on the wood"]])
family("cat_trill", "animals", Obj(level="cat_trill", tags=["cat"]), [["greeting", 3.5,
    "Affectionate friendly street cat making two warm closed-mouth greeting trills and gentle throat murrs outdoors on quiet stone steps, natural air, no humans, no music"]])
family("cat_kitten", "animals", Obj(level="cat_kitten", tags=["cat"]), [["mew", 3.5,
    "A tiny kitten mewing, close, thin high voice, on stone steps outdoors"]])
family("cat_quarrel", "animals", Obj(space="outdoor", level="cat_quarrel", tags=["cat"]), [["night", 6,
    "Two tomcats yowling at each other in a back alley at night, then a hiss and a scuffle, heard from a distance"]])
family("dog_bark", "animals", Obj(level="dog_bark", tags=["dog"]), [["distant", 5.5,
    "A dog barking calmly a few streets away, heard across rooftops with long gaps of quiet between barks"], ["woof",
    2.5, "A large relaxed dog gives one short deep woof, outdoors, then silence"], ["terrier", 3.5,
    "A small terrier barking fast and excited at a front door, indoors"], ["gate", 5,
    "A big guard dog barking deep and slow behind an iron gate, close, stone street"], ["puppy", 4,
    "A playful puppy yipping in a sunny courtyard, light and quick", Obj(level="dog_puppy")]])
family("dog_breath", "animals", Obj(texture="noise", level="dog_breath", tags=["dog"]), [["panting", 6,
    "Calm relaxed dog resting in summer shade breathing softly with gentle rhythmic natural panting, quiet outdoor stone courtyard air, no barking, no humans, no music"],
    ["sigh", 3.5, "A dog lying on a rug breathes out slowly through its nose, just air, no voice"], ["whine", 3.5,
    "A dog whining softly at a door, wanting to go out", Obj(level="dog_whine")]])
family("dog_body", "animals", Obj(level="dog_body", tags=["dog"]), [["claws_boards", 5,
    "A dog trotting across bare wooden floorboards, claws clicking, indoors"]])
family("birds_town", "animals", Obj(space="outdoor", level="gull", tags=["bird"]), [["gulls_harbour", 10,
    "Distant Istanbul Golden Horn seagulls calling softly high overhead above calm harbour water, spacious open sky distance air absorption, natural pauses, never shrill, no humans, no music"],
    ["crows", 8, "Two crows calling from trees across a park, far enough away to sound soft, open air, long pauses",
    Obj(level="crow")], ["pigeons_coo", 10,
    "Pigeons cooing on a stone ledge, low rolling throat sounds, close, quiet courtyard", Obj(level="pigeon_coo")],
    ["pigeons_takeoff", 3.5,
    "Small group of three courtyard pigeons taking off together with soft airy feather wingbeat flutters ascending into open sunlit sky, no humans, no music",
    Obj(level="wing_flutter")]])
family("birds_song", "animals", Obj(space="outdoor", level="songbird", loop=True, tags=["bird"]), [["sparrows_morning",
    12, "A few sparrows chirping in a garden hedge in the morning, single chirps with gaps, some distance away"],
    ["swallows", 10,
    "Barn swallows chattering as they fly past a farmhouse, soft quick twitter coming and going, open air"]])
family("bird_owl", "animals", Obj(space="outdoor", level="owl", tags=["bird"]), [["tawny", 7,
    "Quiet solitary tawny night owl giving two soft distant resonant hoots across a calm moonlit valley with still night air, no humans, no music"]])
family("farm", "animals", Obj(space="outdoor", level="farm_animal", tags=["farm"]), [["rooster", 4,
    "A rooster crowing in a village yard at dawn, some distance away", Obj(level="rooster")]])
family("horse", "animals", Obj(texture="impact", space="outdoor", era=[None, 1950], level="horse_hooves",
    tags=["horse"]), [["walk_cobbles", 7,
    "A shod horse walking slowly over cobblestones, hollow even hoofbeats between houses"]])
family("insects", "animals", Obj(texture="noise", space="outdoor", level="crickets", loop=True, tags=["insect"]),
    [["crickets_dusk", 15,
    "Field crickets on a warm evening, soft pulsing chirps at several distances, open countryside"], ["cicadas", 12,
    "One cicada in a pine tree thirty metres away, dry rasping pulses with pauses, warm open air",
    Obj(usage="Before looping, cut any burst near the start and crossfade the ends.")]])

# ── Balls and table games ───────────────────────────────────────────────────
family("football", "balls", Obj(space="outdoor", era=[1850, None], level="ball_bounce", tags=["ball"]), [["kick_cobble",
    2.5, "A football struck hard with a shoe on a stone street, one full leathery thump and the ball flying off",
    Obj(level="ball_kick")], ["dribble_stone", 5,
    "Leather youth street football bouncing five times with decaying rhythm on granite cobblestones and rebounding lightly off a stone kerb in an open neighborhood alley, no voices, no music"],
    ["trap", 3,
    "Soft cushioned sneaker foot trap and two light rhythmic dribbles of a leather football on dry cobblestones in a quiet street, no voices, no music"],
    ["drop_settle", 5,
    "A football dropped on stone paving and left alone, bouncing lower and faster until it rolls to a stop"],
    ["wall_return", 5, "A football kicked against a brick wall and coming back, again and again, in a narrow street",
    Obj(level="ball_kick")]])
family("basketball", "balls", Obj(era=[1891, None], level="ball_bounce", tags=["ball"]), [["court", 6,
    "Inflated rubber basketball bouncing steadily six times on an outdoor stone courtyard pavement with warm hollow rubber harmonics and subtle masonry echo, no voices, no music"]])
family("small_ball", "balls", Obj(level="ball_table", tags=["ball"]), [["pingpong_rally", 6,
    "Crisp rhythmic ping-pong table tennis ball rally bouncing lightly on a wooden table with clean hollow clicks in a calm hall, no voices, no music"],
    ["pingpong_drop", 4,
    "A table tennis ball dropped on a wooden table and left to bounce, faster and faster until it buzzes to a stop"],
    ["marbles", 4, "Glass marbles knocking together and rolling over packed earth", Obj(level="ball_marble")],
    ["steel_bearing", 5,
    "A steel ball bearing dropped on a marble slab, ringing bounces getting quicker until it stops"]])
family("heavy_ball", "balls", Obj(level="bowling", tags=["ball"]), [["billiards", 5,
    "A billiard shot, cue tip, balls clicking apart, one dropping into a leather pocket, quiet room",
    Obj(level="billiards")]])
family("table_game", "balls", Obj(level="dice_checkers", tags=["game"]), [["backgammon", 8, None,
    Obj(usage="Build it from table_game_dice_throw and table_game_checker_slap, placed one by one. One prompt for a whole game sounds like shaken plastic.")],
    ["checker_slap", 1, "One thick wooden checker slapped down on a hollow wooden board, single hard knock",
    Obj(material="wood", takes=4, usage=IN_SEQUENCE)], ["dice_throw", 1.2,
    "Two small dice thrown onto a wooden board, a few quick clicks, then still", Obj(material="wood", size="small",
    takes=4, usage=IN_SEQUENCE)], ["checker_slide", 1,
    "A flat wooden disc slides a short way over a wooden board and stops with a click", Obj(material="wood",
    size="small", intensity="soft", takes=2, level="chess")], ["chess", 4,
    "Wooden chess pieces with felt bases moved and set down on a wooden board, quiet room", Obj(level="chess")],
    ["tiles", 6, "Rummy tiles shuffled face down on a wooden table, many small plastic clacks"]])

# ── Footsteps ───────────────────────────────────────────────────────────────
family("steps_stone", "footsteps", Obj(level="step_shoe", tags=["stone"]), [["leather_cobble", 8,
    "One person walking alone on dry cobblestones in leather-soled shoes, clear separate footsteps, quiet street"],
    ["kids_run", 5.5,
    "Light brisk sneaker footsteps of a child jogging playfully across sunlit granite cobblestones, lively soft rubber scuffs, outdoor alley air, no voices, no music",
    Obj(level="step_running")], ["heels_marble", 6,
    "A woman's heels walking across a marble hall, sharp clicks with a long echo", Obj(level="step_heel")], ["church",
    8, "Slow footsteps of one person in a large empty stone church, long reverberation after each step"], ["wet_street",
    7, "One person walking on a wet stone street after rain, small splashes under each step"], ["shuffle_old", 7,
    "An old man shuffling slowly over paving stones in worn slippers, uneven short steps"]])
family("steps_wood", "footsteps", Obj(space="indoor", level="step_shoe", tags=["wood"]), [["leather_boards", 6,
    "Leather-soled shoes walking over old oak floorboards, one board creaks"], ["stairs_up", 6,
    "Someone climbing a creaking wooden staircase at an easy pace"], ["barefoot", 5,
    "Bare feet walking on smooth wooden boards, soft and close", Obj(level="step_soft")]])
family("steps_soft", "footsteps", Obj(texture="noise", level="step_soft", tags=["soft"]), [["tatami", 5,
    "Feet in cotton socks walking over woven straw mats, light brushing steps, quiet room"]])
family("steps_loose", "footsteps", Obj(texture="noise", space="outdoor", level="step_loose", tags=["loose"]),
    [["gravel_boots", 7, "Boots walking on a gravel path at an even pace, crunching"], ["snow", 7,
    "Boots walking through deep cold snow, creaking and squeaking"]])
family("steps_modern", "footsteps", Obj(era=[1920, None], level="step_shoe", tags=["modern"]), [["sneakers_asphalt", 6,
    "Rubber-soled sneakers walking on asphalt, light and even, quiet street"], ["terrazzo", 1,
    "One single step of a hard leather heel on a polished stone floor, close, then silence", Obj(takes=3,
    usage=IN_SEQUENCE)]])

# ── Doors, windows, shutters ────────────────────────────────────────────────
family("door", "openings", Obj(level="door_soft", tags=["door"]), [["wood_latch", 4,
    "Heavy historic wooden shop door brass latch clicking open, brief warm aged timber hinge creak, and solid wooden frame closing gently, no voices, no music"],
    ["church_oak", 7, "A huge oak church door opened slowly on iron hinges and closed with a deep boom in a stone nave",
    Obj(level="door_heavy")], ["bronze_latch", 4,
    "A heavy bronze door latch lifted and dropped, ringing in a stone hall", Obj(level="door_heavy")], ["interior", 4,
    "A light panelled interior door opened by its handle and closed softly, quiet house"], ["shop_bell", 4,
    "A shop door opens and a small brass bell above it rings, then the door closes"], ["iron_gate", 5,
    "An old iron garden gate squeaking open and clanging shut", Obj(level="door_heavy")], ["shoji", 4,
    "A paper sliding door gliding along a wooden track and tapping its frame"], ["knock", 3,
    "Knuckles knocking on a thick wooden door, unhurried", Obj(level="cane_tap")], ["key_lock", 5,
    "A large iron key turning in an old lock, the bolt sliding back", Obj(level="key_lock")]])
family("shutter", "openings", Obj(level="shutter_wood", tags=["shutter"]), [["wood_open", 5,
    "Wooden window shutters unlatched and folded back against a stone wall"], ["metal_up", 6,
    "A corrugated metal shop shutter rolled up by hand in the morning, rattling, street outside",
    Obj(level="shutter_metal")], ["lattice", 5, "A wooden lattice screen creaking as it swings on small iron hinges",
    Obj(level="creak")]])
family("window", "openings", Obj(level="window_frame", tags=["window"]), [["casement", 4,
    "An old casement window opened, the handle turning and the frame letting go of the paint"]])
family("cloth", "openings", Obj(texture="noise", level="cloth", tags=["cloth"]), [["curtain_draw", 4,
    "Heavy curtains drawn along a wooden rail, rings sliding"], ["curtain_breeze", 8,
    "Light curtains moving in a breeze at an open window, soft rustle"], ["drawer", 4,
    "A wooden desk drawer pulled open, papers inside shifting, then pushed shut", Obj(level="door_soft")]])

# ── Writing, paper, keys, phones ────────────────────────────────────────────
family("writing", "writing", Obj(level="pen", tags=["writing"]), [["pen_page", 6.5,
    "Fountain pen nib scratching softly across textured cotton rag paper in a quiet warm wooden study followed by one crisp natural book page turn, no voices, no music"],
    ["quill", 7, "A goose quill writing on parchment, scratchy strokes, a pause to dip in the inkwell"], ["reed_pen", 6,
    "A reed pen drawing slow calligraphy strokes on polished paper, dry squeak at the turns"], ["chalk", 6,
    "Chalk writing on a slate blackboard, taps and strokes, classroom", Obj(level="chalk")], ["stylus_wax", 5,
    "A bronze stylus pressing letters into a wax tablet, soft dull scratches, very close"]])
family("paper", "writing", Obj(level="paper", tags=["paper"]), [["page_turn", 3,
    "One large book page turned slowly, thick paper"], ["parchment_turn", 4,
    "A stiff parchment leaf turned in a heavy manuscript, crackling"], ["book_close", 3,
    "A thick old book closed and set down on a wooden table"], ["newspaper", 5,
    "A broadsheet newspaper shaken open and folded"]])
family("typewriter", "devices", Obj(space="indoor", era=[1875, 1995], level="typewriter", tags=["keys"]), [["steady", 7,
    "Vintage manual mechanical typewriter typing steadily with crisp tactile key strikes and one smooth carriage return ding and slide in a quiet wooden study, no voices, no music"],
    ["hesitant", 8, "Someone typing slowly with two fingers on a manual typewriter, uneven pauses, thinking"],
    ["carriage", 4, "A typewriter bell rings and the carriage is pushed back, then the paper is pulled out"]])
family("keyboard", "devices", Obj(space="indoor", era=[1978, None], level="keyboard", tags=["keys"]),
    [["terminal_1980s", 7, "Fast typing on a heavy 1980s computer keyboard with loud mechanical switches"], ["laptop",
    6, "Quiet typing on a laptop keyboard in a small room"]])
family("telephone", "devices", Obj(era=[1880, 2005], level="telephone_small", tags=["phone"]), [["bell_ring", 6,
    "An old black telephone ringing with a real mechanical bell in a hallway", Obj(level="telephone_bell")],
    ["rotary_dial", 6, "A number dialled on a rotary telephone, the dial whirring back each time"]])
family("device_small", "devices", Obj(level="telephone_small", tags=["device"]), [["phone_vibrate", 4,
    "A mobile phone vibrating on a wooden table"], ["oud_radio", 16, None, Obj(level="radio_quiet",
    usage="Play or compose a melody, limit it to about 300 to 3000 Hz and place it in a room. Prompts give loose plucks without a melody and without the radio sound.")],
    ["vinyl_jazz", 12,
    "A slow jazz record with brushed drums and piano playing quietly on a turntable across the room, light surface crackle",
    Obj(level="radio_quiet")]])

# ── Kitchen and tea ─────────────────────────────────────────────────────────
family("tea", "kitchen", Obj(level="tea_glass", tags=["tea"]), [["glass_stir", 4.5,
    "Delicate Turkish tulip tea glass set gently onto a small porcelain saucer followed by three light delicate metal teaspoon stirs, warm natural terrace air, never shrill ringing, no voices, no music"],
    ["tray", 5, "A metal tray of tea glasses carried and set down on a table, glasses trembling"], ["cup_saucer", 3,
    "A porcelain cup set down on its saucer, close, quiet salon"]])
family("coffee", "kitchen", Obj(texture="noise", level="cooking", tags=["coffee"]), [["hand_mill", 6,
    "Coffee beans ground in a brass hand mill, crank turning steadily"], ["copper_pot", 6,
    "Coffee foaming up in a small copper pot over a flame, then poured into a tiny cup", Obj(level="kettle")]])
family("cooking", "kitchen", Obj(texture="noise", level="cooking", tags=["cooking"]), [["knife_board", 5,
    "A kitchen knife chopping vegetables on a wooden board, steady and quick", Obj(level="hammer_small")],
    ["pan_sizzle", 7, "Onions sizzling in butter in an iron pan, stirred with a wooden spoon"]])
family("drinkware", "kitchen", Obj(level="tableware", tags=["glass"]), [["clink", 3,
    "Two wine glasses touched together in a toast, one clear note"], ["cork", 4,
    "A cork pulled from a wine bottle and wine poured into a glass"]])

# ── Smoking and canes ───────────────────────────────────────────────────────
family("match", "smoking", Obj(texture="noise", era=[1830, None], level="match", tags=["match"]), [["strike", 3,
    "A wooden match struck on a matchbox, flaring up and burning quietly, close"], ["shake_out", 3,
    "A burning match shaken out and dropped into a glass ashtray"]])
family("lighter", "smoking", Obj(era=[1910, None], level="match", tags=["lighter"]), [["petrol", 3,
    "A metal petrol lighter flipped open, flint wheel struck, flame, lid snapped shut"]])
family("pipe", "smoking", Obj(texture="noise", level="smoking_small", tags=["pipe"]), [["puffs", 5,
    "Close sound of lips puffing on a pipe stem, soft wet pops and small breaths of smoke"]])
family("cigar", "smoking", Obj(texture="noise", era=[1800, None], level="smoking_small", tags=["cigar"]), [["cut", 3,
    "A cigar cutter snipping the end of a cigar"], ["draw", 5,
    "A slow draw on a cigar, faint crackle of burning leaf, then a long exhale of smoke"], ["stub", 4,
    "A cigar pressed out in a heavy ceramic ashtray"]])
family("cane", "canes", Obj(level="cane_tap", tags=["cane"]), [["walk_stone", 7,
    "An old man walking on paving stones with a wooden cane, slow steps with a cane tap on every second step"],
    ["tap_wood", 5, "A walking stick with a metal tip tapping along a wooden floor"], ["rubber_tile", 6,
    "A cane with a rubber tip set down on hallway tiles, dull soft thuds with slow footsteps"]])

# ── Market, craft, transport, machines ──────────────────────────────────────
family("metalwork", "craft", Obj(era=[None, 1960], level="hammer_metal", tags=["metal"]), [["coppersmith", 7,
    "A coppersmith hammering a copper bowl over a stake in a small shop, bright ringing taps in rhythm"], ["anvil", 6,
    "A blacksmith striking hot iron on an anvil, one heavy blow and small bounces between"], ["bench_tools", 7,
    "A metal file working on steel in a vice, then a spanner put down on an iron bench", Obj(level="hammer_small")]])
family("woodwork", "craft", Obj(level="hammer_small", tags=["wood"]), [["hand_saw", 6,
    "A hand saw cutting through a pine plank, long even strokes", Obj(level="hand_saw")], ["cobbler", 6,
    "Traditional shoemaker cobbler tapping a leather shoe heel steadily with a small tack hammer on a wooden shoe last, warm damped leather thuds in a small workshop, no voices, no music"],
    ["stone_chisel", 6, "A mason tapping a chisel into limestone with a mallet, chips falling",
    Obj(level="stone_chisel")]])
family("textile", "craft", Obj(level="loom", tags=["textile"]), [["loom", 8,
    "A wooden handloom in use, shuttle sliding across and the beater knocking"]])
family("barber", "craft", Obj(space="indoor", level="scissors", tags=["barber"]), [["scissors", 5.5,
    "Traditional barber snipping hair rhythmically with sharp steel scissors in a quiet tiled barbershop, crisp delicate metallic shears with subtle room air, no voices, no music"],
    ["razor_strop", 5, "A straight razor stropped back and forth on a leather strap", Obj(level="razor")]])
family("street_work", "craft", Obj(texture="noise", space="outdoor", level="chair_scrape", tags=["street"]), [["broom",
    6, "A person sweeping a stone doorstep with a straw broom, slow long strokes with pauses, dry bristles",
    Obj(level="broom")], ["pulley_basket", 7, None, Obj(level="rope",
    usage=f"Build it from strain_pulley_squeak and strain_rope_creak, one pair per pull. One prompt for the whole action gives only rustling. {NEEDS_PICTURE}")],
    ["chair_scrape", 3.5,
    "Wooden cafe chair legs gently nudged and scraped briefly across brick sidewalk pavement, short realistic outdoor foley, no voices, no music"],
    ["handcart", 7, "A wooden handcart with iron-rimmed wheels pushed over cobblestones, rattling past",
    Obj(level="handcart")]])
family("bell", "signals", Obj(level="bell_large", tags=["bell"]), [["church_distant", 8,
    "Distant historic bronze church bell tolling three slow solemn resonant strikes across rooftops in warm open afternoon air with soft distance rolloff, no voices, no music"],
    ["cloister", 7,
    "A large bronze church bell struck once, deep low note with a long slow decay, heard from a garden nearby",
    Obj(takes=2, level="bell_hand")], ["bicycle", 3, "A bicycle bell rung twice on a quiet street",
    Obj(level="bell_bicycle")], ["tram", 6, "An old electric tram ringing its bell and rolling past on rails",
    Obj(level="tram")]])
family("horn", "signals", Obj(space="outdoor", era=[1840, None], level="ship_horn", tags=["horn"]), [["ferry", 7,
    "A ferry sounding its deep horn far out on the water, quiet harbour before and after, echo from the hills"]])
# The call to prayer is a sacred text. A generator garbles it, so it has no prompt: supply a recording
# or a sung version whose words were checked.
family("call_to_prayer", "signals", Obj(space="outdoor", level="prayer_call_far", tags=["voice", "prayer"]),
    [["distant", 20, None, Obj(size="large", distance="far", intensity="soft",
    usage="Play whole phrases only. Do not cut, loop, or change the pitch. Do not lay music, laughter, or shouting over it.")]])
family("machine", "machines", Obj(era=[1780, None], level="machine_room", loop=True, tags=["machine"]), [["line_shaft",
    12, "A line shaft turning in an old factory, leather belts slapping in a steady rhythm, bearings humming",
    Obj(texture="noise", level="factory")], ["steam", 8,
    "Steam hissing softly from a valve on an old engine, with slow piston strokes", Obj(texture="noise",
    level="factory")], ["computer_room", 12,
    "A 1980s computer room, cooling fans humming, a tape drive starting and stopping", Obj(texture="noise")],
    ["crt_monitor", 6, "An old television set switched on, a click, the tube warming with a faint static crackle",
    Obj(loop=False, level="hum")]])
family("clock", "machines", Obj(space="indoor", era=[1650, None], level="clock_tick", loop=True, tags=["clock"]),
    [["study_tick", 18,
    "Ultra-quiet warm vintage wooden library night study room tone, extremely subtle distant wooden pendulum wall clock ticking softly and calm still interior air, cozy scholarly silence, no voices, no music"],
    ["mantel_strike", 8, "An antique mantel clock striking four on a small mellow gong in a quiet salon",
    Obj(loop=False, level="clock_strike")]])
family("vehicle", "machines", Obj(space="outdoor", era=[1900, None], level="car_pass", tags=["vehicle"]),
    [["modern_pass", 7, "A modern car passing on a wet street at moderate speed", Obj(texture="noise")]])

# ── Liquids ─────────────────────────────────────────────────────────────────
family("waves", "water", Obj(group="liquids", space="outdoor", level="waves_small", loop=True, tags=["water", "wave"]),
    [["quay_boats", 20,
    "Historic Istanbul Golden Horn waterfront harbour ambience, gentle calm water lapping softly against a stone quay wall, subtle creaking moored wooden boat ropes, spacious open harbour air, no voices, no music",
    Obj(material="stone", size="small", intensity="soft", level="water_lapping")], ["quay_lap", 12,
    "Small ripples lapping and gulping in the gaps of a stone quay wall, very close to the water, calm",
    Obj(material="stone", size="small", intensity="soft", level="water_lapping")], ["pebbles_small", 14,
    "Small waves breaking on a pebble beach, stones rattling as the water drags them back", Obj(material="pebbles",
    size="small")], ["sand_wash", 12,
    "Gentle waves washing up a flat sandy beach one after another, steady rhythm, soft hiss of foam sinking into the sand",
    Obj(material="sand", size="medium")], ["surf_heavy", 16,
    "Heavy ocean surf crashing on an open beach, deep booms and roaring foam", Obj(material="sand", size="large",
    intensity="strong", level="surf")], ["hull_slap", 10,
    "Water slapping against the hollow wooden hull of a small moored boat", Obj(material="wood", size="small",
    level="water_lapping")], ["cliff_far", 14, "The sea far below a high cliff, slow distant surf and open air",
    Obj(material="rock", size="large", distance="far", intensity="soft", level="surf_far")]])
family("wave_break", "water", Obj(group="liquids", space="outdoor", level="waves_small", tags=["water", "wave"]),
    [["pebbles_one", 4, "One single small wave breaks on pebbles and drains away, then quiet", Obj(material="pebbles",
    size="small", takes=3)]])
family("water_run", "water", Obj(group="liquids", level="water_run", loop=True, tags=["water"]), [["brook", 12,
    "A narrow brook bubbling over small stones, close, clear and light", Obj(material="pebbles", size="small",
    space="outdoor")], ["river", 12, "A wide river flowing past steadily, deep and even, heard from the bank",
    Obj(material="water", size="large", space="outdoor", distance="middle", level="river")], ["courtyard_fountain", 14,
    "A small marble fountain splashing in the middle of a stone courtyard, heard from under the arches, a few sparrows far off",
    Obj(material="stone", size="small", space="outdoor", room="courtyard", distance="middle", intensity="soft")],
    ["wall_spout", 10, "A thin stream of water falling from a brass spout into a full marble basin, close",
    Obj(material="stone", size="small", room="courtyard")], ["gutter", 10,
    "Rainwater running down a metal downpipe and gurgling into a stone street gutter after a storm",
    Obj(material="metal", size="medium", space="outdoor", room="street")], ["bamboo_spout", 10,
    "A trickle of water filling a bamboo tube that tips and knocks on a stone, garden", Obj(material="wood",
    size="small", space="outdoor", room="garden")], ["oars", 8,
    "Wooden oars rowing a small boat, oarlocks creaking, water dripping between strokes", Obj(material="wood",
    size="medium", space="outdoor")], ["underwater", 10,
    "Underwater in a calm sea, muffled low rumble and slow bubbles rising past the ear", Obj(material="water",
    size="large", room="underwater", intensity="soft", level="water_lapping")]])
family("water_drip", "water", Obj(group="liquids", level="water_drip", tags=["water", "drip"]), [["cave", 12,
    "Slow drips falling into a deep pool inside a large cave, long echo after each drop", Obj(material="rock",
    size="small", room="cave", loop=True)], ["atrium_pool", 12,
    "Water lapping quietly in a shallow stone pool inside a tall open room, a few drips", Obj(material="stone",
    size="small", room="hall", loop=True, intensity="soft", level="water_lapping")], ["basin_single", 2,
    "One single water drop falling into a filled ceramic basin, close, dry room", Obj(material="ceramic", size="small",
    room="small", takes=3)], ["eaves", 10,
    "Water dripping from roof eaves onto stone after the rain has stopped, irregular drops", Obj(material="stone",
    size="small", space="outdoor", room="street", loop=True)]])
family("pour", "liquid", Obj(group="liquids", level="pour", tags=["pour", "vessel"]), [["tea_glass", 5,
    "Hot tea poured from a small teapot into a thin glass, the pitch rising as the glass fills, close",
    Obj(material="glass", size="small")], ["water_glass", 3.5,
    "Water poured into an empty drinking glass until it is nearly full, close", Obj(material="glass", size="medium",
    takes=3)], ["clay_jug", 5, "Water poured into a deep empty clay jug, hollow and dark, rising as it fills",
    Obj(material="clay", size="large")], ["metal_basin", 4,
    "Water poured from a height into an empty copper basin, bright metallic drumming", Obj(material="metal",
    size="large", intensity="strong", level="pour_loud")], ["wine_glass", 4,
    "Red wine poured gently into a large thin wine glass from a bottle, soft glugs", Obj(material="glass",
    size="medium", intensity="soft")], ["kettle_bowl", 5,
    "Hot water poured slowly from an iron kettle into a thick ceramic tea bowl, quiet room", Obj(material="ceramic",
    size="small", intensity="soft")], ["well_bucket", 7,
    "A wooden bucket lowered on a rope into a stone well and splashing far below", Obj(material="stone", size="large",
    room="well", distance="middle", level="splash")]])
family("liquid_handled", "liquid", Obj(group="liquids", level="splash_small", tags=["vessel"]), [["bucket_slosh", 8,
    "A full bucket of water carried by hand, water sloshing with each step, handle squeaking", Obj(material="metal",
    size="large", loop=True)], ["stir_cup", 4, "A spoon stirring coffee in a heavy ceramic cup, dull round clinks",
    Obj(material="ceramic", size="small", level="tea_glass")], ["sip", 1.5, "A single quiet sip of hot tea, close",
    Obj(material="glass", size="small", intensity="soft", takes=2, level="sip")], ["spill_stone", 2,
    "A cup of water spilled onto a stone floor, one splat and small drops", Obj(material="stone", size="small",
    takes=3)], ["splash_small", 1.5, "A small stone dropped into still water, one plop", Obj(material="water",
    size="small", space="outdoor", takes=3)], ["splash_large", 3,
    "A person jumping into deep water, one big splash and falling spray", Obj(material="water", size="large",
    space="outdoor", intensity="strong", level="splash")], ["boil", 10,
    "A pot of water at a full rolling boil on a stove, lid rattling", Obj(material="metal", size="medium", loop=True,
    intensity="strong", level="boiling")], ["simmer", 10, "A thick soup simmering slowly in a clay pot, lazy bubbles",
    Obj(material="clay", size="medium", loop=True, intensity="soft", level="kettle")], ["kettle", 10,
    "An iron kettle warming on coals, faint singing of the water before it boils", Obj(material="metal", size="small",
    loop=True, intensity="soft", level="kettle")]])
family("rain", "weather", Obj(group="liquids", level="rain_moderate", loop=True, tags=["rain"]), [["cobbles_light", 14,
    "Light rain on a cobbled street, many small drops all around, roof edges dripping, nobody about",
    Obj(material="stone", space="outdoor", room="street", intensity="soft", level="rain_light")], ["window_indoor", 14,
    "Rain pattering on an old wooden window heard from inside a quiet room, drops ticking on the glass",
    Obj(material="glass", space="indoor", room="small")], ["downpour", 14,
    "A heavy downpour on a stone street, water rushing in the gutters", Obj(material="stone", space="outdoor",
    room="street", intensity="strong", level="rain_heavy")], ["leaves", 12,
    "Light rain falling on broad garden leaves, irregular drops", Obj(material="leaves", space="outdoor", room="garden",
    intensity="soft", level="rain_light")], ["tent", 12, "Rain drumming on the felt roof of a tent, heard from inside",
    Obj(material="felt", space="indoor", room="small")]])

# ── Winds ───────────────────────────────────────────────────────────────────
family("wind", "wind", Obj(group="winds", space="outdoor", level="wind_steady", loop=True, tags=["wind"]),
    [["breeze_light", 12, "Soft steady air moving over an open terrace on a mild day, even and calm, faint leaves",
    Obj(material="air", size="small", intensity="soft", level="wind_light")], ["steppe", 12,
    "Wind crossing a flat treeless plain, very low and even, a deep soft push of air with no whistle",
    Obj(material="air", size="large")], ["street_gusts", 12,
    "Gusts of wind rushing through a narrow street between tall houses, a loose sign knocking", Obj(material="stone",
    size="medium", room="street", intensity="strong", level="wind_strong")], ["pass", 14,
    "Steady cool wind moving over bare rock on a high mountain pass, air whistling faintly between stones, wide open space",
    Obj(material="rock", size="large")], ["pines", 12, "Wind in tall pine trees, a deep soft rushing high above",
    Obj(material="needles", size="large", distance="middle")], ["leaves_courtyard", 18,
    "Warm gentle autumn breeze rustling softly through dry plane-tree leaves in a quiet stone courtyard, smooth organic leaf motion without microphone wind buffeting or hiss, no voices, no music",
    Obj(material="leaves", size="medium", room="courtyard", intensity="soft", level="leaves")], ["grass_dry", 12,
    "Tall dry reeds and grass stems brushing and scratching against each other in a breeze, very close, crisp and light",
    Obj(material="grass", size="small", level="leaves")], ["bamboo", 10,
    "Wind in a bamboo grove, hollow stems knocking together and thin leaves rustling", Obj(material="wood",
    size="medium", room="garden")], ["winter_snow", 12,
    "Fierce winter blizzard between wooden houses, howling gusts rising and falling, dry snow pelting the walls",
    Obj(material="snow", size="large", intensity="strong", level="wind_strong")], ["desert_sand", 12,
    "Dry wind blowing fine sand over dunes, soft hissing grains, open desert", Obj(material="sand", size="large")],
    ["awning_flap", 8, "A canvas shop awning flapping and snapping in the wind", Obj(material="canvas", size="medium",
    room="street", level="canvas_flap")], ["sail", 8, "A large sail luffing on a wooden ship, heavy cloth and rigging",
    Obj(material="canvas", size="large", level="canvas_flap")]])
family("wind_indoors", "wind", Obj(group="winds", space="indoor", level="wind_steady", loop=True, tags=["wind"]),
    [["window_gap", 10,
    "Wind whistling through a thin gap in an old window frame, rising and falling, inside a quiet room",
    Obj(material="wood", size="small", room="small")], ["chimney", 12,
    "Wind moaning low in a brick chimney, heard from the fireplace of a dark room", Obj(material="brick", size="medium",
    room="small")], ["storm", 14,
    "A storm outside heard from indoors, muffled gusts pressing on the house, shutters knocking, rain on the wall",
    Obj(material="wood", size="large", room="small", distance="middle", intensity="strong")], ["window_rattle", 8,
    "Loose window panes rattling in their frame in gusts of wind, heard from indoors", Obj(material="glass",
    size="small", room="small")]])
family("gust", "wind", Obj(group="winds", space="outdoor", level="wind_strong", tags=["wind"]), [["trees", 5,
    "One strong gust of wind passing through trees and dying away", Obj(material="leaves", size="large", takes=3)]])
family("snowfall", "wind", Obj(group="winds", space="outdoor", level="snow_hush", loop=True, tags=["snow"]), [["hush",
    12, "A silent snowy field at night, very soft steady air, nothing else", Obj(material="snow", size="large",
    distance="far", intensity="soft")]])

# ── Cracking and breaking ───────────────────────────────────────────────────
family("fire", "fire", Obj(group="cracks", level="fire", loop=True, tags=["fire"]), [["hearth", 14,
    "A log fire burning in a stone fireplace, dry wood crackling with soft pops, quiet room", Obj(material="wood",
    size="medium", space="indoor", room="small")], ["campfire", 12,
    "A campfire at night outdoors, branches crackling and sparks popping, open air", Obj(material="wood", size="medium",
    space="outdoor")], ["brazier", 10,
    "Charcoal glowing in a copper brazier, tiny clicks and faint crackle, still room", Obj(material="charcoal",
    size="small", space="indoor", room="small", intensity="soft", level="fire_small")], ["stove", 10,
    "An iron wood stove burning, muffled roar behind the door and ticking metal", Obj(material="metal", size="medium",
    space="indoor", room="small")]])
family("fire_event", "fire", Obj(group="cracks", level="fire_pop", tags=["fire", "crack"]), [["pop", 1.5,
    "A single loud snap of burning wood in a campfire, sharp and dry", Obj(material="wood", size="small", takes=4)],
    ["log_split", 3, "A big burning log splits with a loud crack and falls apart in a fireplace", Obj(material="wood",
    size="large", takes=2, intensity="strong")], ["embers_settle", 4,
    "Embers collapse and settle in a dying fire, soft crumbling and small sparks", Obj(material="charcoal",
    size="medium", takes=2, intensity="soft", level="crumble")]])
family("crack_wood", "cracks", Obj(group="cracks", level="crack_small", tags=["crack", "wood"]), [["twig", 1,
    "A dry twig snapped underfoot, one quick snap", Obj(material="wood", size="small", space="outdoor", takes=4)],
    ["branch", 2.5, "A thick tree branch cracking and breaking off, splintering wood", Obj(material="wood",
    size="large", space="outdoor", takes=3, intensity="strong", level="crack_large")], ["floorboard", 2,
    "An old floorboard creaks and cracks under one slow step, quiet house", Obj(material="wood", size="medium",
    space="indoor", room="small", takes=4, level="creak")], ["beam", 5,
    "Heavy roof beams of an old house groaning and ticking as the timber cools at night", Obj(material="wood",
    size="large", space="indoor", room="hall", takes=2, level="creak")]])
family("crack_ice", "cracks", Obj(group="cracks", space="outdoor", level="crack_large", tags=["crack", "ice"]),
    [["pond", 3, "Thin ice on a pond cracking under pressure, a sharp crack running across the surface",
    Obj(material="ice", size="medium", takes=3)], ["glacier", 6,
    "A deep crack inside a glacier, a low boom that echoes through the ice", Obj(material="ice", size="large",
    distance="far", takes=2, intensity="strong", level="ice_deep")]])
family("break_brittle", "cracks", Obj(group="cracks", level="break_brittle", tags=["break"]), [["glass", 2,
    "A drinking glass dropped and shattering on a stone floor", Obj(material="glass", size="small", takes=3)],
    ["ceramic", 2, "A ceramic plate dropped on tiles, breaking into a few heavy pieces", Obj(material="ceramic",
    size="medium", takes=3)], ["clay_dry", 1.5, "A piece of dry clay broken in two hands, dull crumbling snap",
    Obj(material="clay", size="small", takes=3, intensity="soft", level="crumble")]])
family("crack_food", "cracks", Obj(group="cracks", level="crack_small", tags=["crack", "food"]), [["walnut", 1.2,
    "A walnut shell cracked in a nutcracker, one crunch", Obj(material="shell", size="small", takes=4)], ["bread_crust",
    2, "A crusty loaf of bread torn open by hand, crust crackling", Obj(material="bread", size="medium", takes=3,
    intensity="soft", level="crumble")]])
family("strain", "cracks", Obj(texture="noise", group="cracks", level="creak", tags=["creak"]), [["leather", 2.5,
    "Stiff leather creaking as someone shifts in an old saddle", Obj(material="leather", size="medium", takes=3)],
    ["rope_snap", 1.5, "A tight rope snapping with a whip-like crack", Obj(material="rope", size="medium", takes=3,
    intensity="strong", level="rope_snap")], ["rope_mooring", 7,
    "Thick mooring ropes creaking as a wooden ship moves against the quay", Obj(material="rope", size="large",
    space="outdoor")], ["pulley_squeak", 1.5,
    "A rusty iron pulley wheel turning a little and giving one dry squeak, close", Obj(material="metal", size="small",
    takes=3, usage=NEEDS_PICTURE)], ["rope_creak", 2, "A thick hemp rope under load creaks slowly over a wooden beam",
    Obj(material="rope", size="medium", usage=NEEDS_PICTURE)]])
family("rock", "cracks", Obj(group="cracks", space="outdoor", level="rock_fall", tags=["crack", "stone"]), [["slab",
    2.5, "A stone slab splitting with one hard crack in a quarry", Obj(material="stone", size="large", takes=2,
    intensity="strong", level="crack_large")], ["fall", 5,
    "Rocks breaking loose and tumbling down a mountain slope, small stones following", Obj(material="rock",
    size="large", distance="middle", takes=2, intensity="strong")], ["pebbles_slide", 3,
    "A handful of small stones sliding down a dry slope", Obj(material="pebbles", size="small", takes=2,
    intensity="soft", level="crumble")]])
family("thunder", "thunder", Obj(group="cracks", space="outdoor", level="thunder_near", tags=["thunder"]), [["near", 8,
    "A sharp thunder crack directly overhead, then a rumble fading away", Obj(material="air", size="large", takes=3,
    intensity="strong")], ["middle", 9, "Thunder a kilometre or two away, a tearing roll that breaks into rumbles",
    Obj(material="air", size="large", distance="middle", level="thunder_middle")], ["far", 9,
    "Thunder rolling slowly far away behind hills, long and low", Obj(material="air", size="large", distance="far",
    intensity="soft", level="thunder_far")]])

# ── People without words ────────────────────────────────────────────────────
family("person", "people", Obj(level="laugh_soft", tags=["person"]), [["laugh_old_man", 2.5,
    "An elderly man laughs quietly at a joke at a cafe table, wheezy and real", Obj(size="small", takes=2)],
    ["laugh_children", 5, "Children giggling and running past in a street", Obj(space="outdoor", distance="middle",
    level="laugh_loud")], ["cough", 2.5, "An old man coughing twice and clearing his throat, quiet room", Obj(takes=2,
    level="cough")], ["sigh", 2.5, "A tired woman lets out a long sigh as she sits down", Obj(takes=2, level="sigh")],
    ["hum_woman", 8, "A woman humming a slow lullaby quietly while working in the next room", Obj(distance="middle",
    level="voice_hum")], ["whistle", 5, "A man whistling a simple tune as he walks along a street", Obj(space="outdoor",
    distance="middle", level="whistling")], ["call_far", 4, None, Obj(space="outdoor", distance="far",
    level="crowd_far", takes=2,
    usage="Use a real or designed voice with two short wall reflections and little tail. A separate echo or a long reverb sounds like a canyon.")]])

# ── People at a distance ────────────────────────────────────────────────────
family("crowd", "crowds", Obj(level="crowd_cafe", loop=True, tags=["crowd"]), [["bazaar", 14,
    "Many people talking low in a big covered stone market hall, a soft blurred echoing murmur, shuffling feet",
    Obj(level="crowd_busy")], ["cafe_few", 12,
    "A quiet pavement cafe, low blurred talk at a few tables some way off, one cup set down"], ["teahouse", 24, None,
    Obj(level="crowd_busy",
    usage=f"{LAYER_VOICES} A line that can be made out must not come round twice in one scene.")], ["salon", 48, None,
    Obj(usage=LAYER_VOICES)], ["chant_far", 12,
    "Monks singing plainchant far away in a stone church, heard through thick walls", Obj(level="crowd_far")],
    ["applause_small", 7, "About thirty people applauding politely in a small hall, then stopping",
    Obj(level="applause_small")]])

# ── Rooms and places ────────────────────────────────────────────────────────
family("room", "places", Obj(space="indoor", level="room_quiet", loop=True, tags=["room"]), [["workshop", 12,
    "A quiet timber workshop, a wall clock ticking, wood creaking now and then, someone sanding far off"],
    ["scriptorium", 12,
    "A vaulted stone writing room in a monastery, pens scratching at several desks, a page turned, cool echo"],
    ["nave_empty", 12, "The inside of a huge empty cathedral, soft air movement, a distant door, long echo"]])
family("street", "places", Obj(space="outdoor", level="street_quiet", loop=True, tags=["street"]), [["sunny_lane", 12,
    "A narrow old cobbled lane on a sunny afternoon, sparrows on the wires, a neighbour talking behind a window, dishes in a kitchen"],
    ["gaslit_night", 12,
    "A wet Victorian street at night, a carriage passing two streets away, drips, a distant church clock"],
    ["city_modern", 12, "A modern city side street by day, distant traffic, a scooter passing, footsteps",
    Obj(level="street_city")]])
family("open_place", "places", Obj(space="outdoor", level="place_quiet", loop=True, tags=["open"]), [["stoa", 12,
    "A marble colonnade beside a sunny square, cicadas in the distance, a few people talking far away, sandals on stone"],
    ["cloister_garden", 12,
    "A quiet walled herb garden in the morning, one small bird, slow sandals on stone some way off, still air"]])

# Families by id.
SOUND_FAMILIES = freeze_data(FAMILY)

# Every member by key.
SOUND_CATALOG = freeze_data(MEMBER)

SOUND_CATEGORIES = freeze_data(sort([*Set([f.category for f in values(FAMILY)])]))

# Priority groups that span several families: liquids, winds, and cracking or breaking.
SOUND_GROUPS = freeze_data(from_entries([[g, freeze_data([f.id for f in [f for f in values(FAMILY) if f.group == g]])]
    for g in ["liquids", "winds", "cracks"]]))

RANK = freeze_data(Obj(preferred=0, accepted=1, unheard=1, retired=2))

def byQuality(list_):
    def fn(item):
        m = at(item, 0)
        return m
    return map_with(sort([[m, i] for i, m in enumerate(list_)], lambda a, b: got if truthy(got := RANK[a[0].quality]
        - RANK[b[0].quality]) else a[1] - b[1]), fn)

def getSound(key):
    """One member by key, or the best member of a family."""
    if has_own(MEMBER, key):
        return MEMBER[key]
    if has_own(FAMILY, key):
        return byQuality([MEMBER[k] for k in FAMILY[key].members])[0]
    raise RangeError(f"getSound: unknown sound \"{text(key)}\" (see SOUND_CATALOG and SOUND_FAMILIES)")

def soundFileKeys(key):
    """Names of a member's recordings: the key itself, then `key__2`, `key__3`, ..."""
    src = getSound(key)
    takes, k = src.takes, src.key
    return [f"{text(k)}__{text(i + 1)}" if i else k for i in irange(takes)]

EXACT = freeze_data(["category", "group", "family", "use", "material", "size", "distance", "room", "intensity",
    "quality"])

def querySounds(filter=undefined):
    """Members that match every given field: `category`, `group`, `family`, `use`, `material`, `size`,
    `distance`, `room`, `intensity`, `quality`, `space`, `year`, `tag`. Members with space 'any' match
    both. Preferred members come first, and retired ones appear only when `quality` asks for them.
    """
    if filter is undefined:
        filter = Obj()
    for k in js_keys(filter):
        if not includes(EXACT, k) and not k in ("space", "year", "tag",):
            raise RangeError(f"querySounds: unknown field \"{text(k)}\" (expected {join([*EXACT, "space", "year", "tag"], ", ")})")
        if at(SOUND_FIELDS, k) and not includes(at(SOUND_FIELDS, k), at(filter, k)):
            raise RangeError(f"querySounds: {text(k)} must be one of {join(at(SOUND_FIELDS, k), ", ")} (got \"{text(at(filter, k))}\")")
    space, year, tag = filter.space, filter.year, filter.tag
    return [r for r in byQuality(values(MEMBER)) if (r.quality != "retired" or filter.quality == "retired")
        and all(at(filter, k) is undefined or at(r, k) == at(filter, k) for k in EXACT) and (space is undefined
        or space == "any" or r.space == "any" or r.space == space) and (year is undefined or (at(r.era,
        0) is None or year >= r.era[0]) and (at(r.era, 1) is None or year <= r.era[1])) and (tag is undefined
        or includes(FAMILY[r.family].tags, tag))]

def pickTake(key, index=0, seed=1):
    """Recording number `index` of a member in a fixed shuffled order. Neighbouring events never share
    a recording while the member has more than one, and the same inputs always give the same one.
    """
    if not is_integer(index) or index < 0:
        raise RangeError(f"pickTake: index must be a whole number, 0 or more (got {text(index)})")
    names = soundFileKeys(key)
    n = len(names)
    s = abs(math.trunc(seed))
    def gcd(a, b):
        return gcd(b, rem(a, b)) if b else a
    step = 1 + s % max(1, n - 1)
    while gcd(step, n) != 1:
        step -= 1
    return names[rem(s + index * step, n)]

