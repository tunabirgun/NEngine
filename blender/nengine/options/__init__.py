# SPDX-License-Identifier: GPL-3.0-or-later
"""The option tables also define the portable preset format."""
from dataclasses import dataclass
import json
from math import isfinite, radians

from .materials import MATERIAL_CATALOG, MaterialMeta, material_fields, material_meta, material_presets


@dataclass(frozen=True)
class Field:
    name: str
    label: str
    unit: str
    limits: tuple
    default: object
    group: str
    level: int
    presets: dict
    tooltip: str
    extra: bool = False
    hard: tuple = None  # wider limits for typed values, where the sliders stop at `limits`

    def matches(self, text):
        return text.casefold() in f'{self.label} {self.group} {self.tooltip} {self.unit}'.casefold()


RGB = (0., 1.)
BOOKCASE = (
    Field("width", "Width", "m", (0.4, 2.4), 1.0, "Size", 2,
          {"Low": 1.4, "Library": 1.8}, "Set the width between the outside faces", hard=(0.2, 6.)),
    Field("height", "Height", "m", (0.6, 3.), 2., "Size", 2,
          {"Low": 0.92, "Library": 2.5}, "Measure from the floor to the top board, excluding the crown", hard=(0.3, 6.)),
    Field("depth", "Depth", "m", (0.18, 0.65), 0.3, "Size", 2,
          {"Library": 0.38}, "Set the distance from the back to the front edge", hard=(0.1, 1.5)),
    Field("shelves", "Shelves", "count", (1, 10), 5, "Size", 2,
          {"Low": 2, "Library": 7}, "Space this many shelves evenly above the base", hard=(1, 30)),
    Field("colour", "Colour", "rgb", RGB, (0.072, 0.043, 0.028), "Size", 2,
          {"Low": (0.42, 0.245, 0.11)}, "Tint the timber, including the lighter back panel"),
    Field("board", "Board", "m", (0.012, 0.035), 0.025, "Construction", 3,
          {"Library": 0.032}, "Set the thickness of the shelves and top"),
    Field("sides", "Sides", "m", (0.015, 0.06), 0.03, "Construction", 3,
          {"Library": 0.045}, "Set the thickness of both upright panels"),
    Field("base", "Base", "m", (0.02, 0.12), 0.08, "Construction", 3,
          {"Low": 0.05}, "Raise the bottom shelf above the floor"),
    Field("crown", "Crown", "bool", (False, True), True, "Construction", 3,
          {"Low": False}, "Add a projecting cap above the top board"),
    Field("back", "Back", "bool", (False, True), True, "Construction", 3,
          {}, "Close the rear of the case with a thin panel"),
    Field("wear", "Wear", "%", (0., 100.), 0., "Finish", 3,
          {"Library": 38.}, "Fade the timber and dull the polish"),
    Field("books", "Books", "%", (0., 100.), 0., "Finish", 3,
          {"Low": 42., "Library": 86.}, "Fill a share of each shelf with bound books"),
)
PERSON = (
    Field("height", "Height", "m", (1.45, 2.05), 1.72, "Body", 2,
          {"Tall": 1.91, "Short": 1.55}, "Scale the person and keep the feet on the floor", hard=(1.2, 2.3)),
    Field("build", "Build", "%", (82., 120.), 100., "Body", 2,
          {"Tall": 93., "Short": 107.}, "Change shoulder and hip width together", hard=(70., 140.)),
    Field("shirt", "Shirt", "rgb", RGB, (0.274677, 0.238398, 0.194618), "Body", 2,
          {"Tall": (0.055, 0.154, 0.19), "Short": (0.35, 0.115, 0.065)}, "Colour the shirt and sleeves"),
    Field("trousers", "Trousers", "rgb", RGB, (0.061246, 0.045186, 0.035601), "Body", 2,
          {"Short": (0.12, 0.105, 0.078)}, "Tint both trouser legs"),
    Field("skin", "Skin", "rgb", RGB, (0.446136, 0.322607, 0.244342), "Appearance", 3,
          {"Tall": (0.25, 0.134, 0.087)}, "Set the colour of the face, neck and hands"),
    Field("hair", "Hair", "rgb", RGB, (0.011612, 0.009134, 0.006512), "Appearance", 3,
          {"Short": (0.16, 0.074, 0.028)}, "Choose the base hair colour before greying"),
    Field("shoes", "Shoes", "rgb", RGB, (0.023153, 0.015996, 0.012286), "Appearance", 3,
          {"Tall": (0.069, 0.03, 0.018)}, "Tint the leather from heel to toe"),
    Field("grey", "Grey Hair", "%", (0., 100.), 0., "Appearance", 3,
          {"Short": 52.}, "Blend silver into the hair"),
)
WALK = (
    Field("speed", "Speed", "m/s", (0.20, 1.95), 1.12, "Pace", 2,
          {"Calm": 0.79, "Hurried": 1.85, "Tired": 0.62, "Old": 0.22, "Carrying": 1.13,
           "Sneaking": 0.67}, "Set the walking speed on the steady part of the path"),
    Field("energy", "Energy", "%", (0., 100.), 50., "Pace", 2,
          {"Calm": 35., "Hurried": 85., "Tired": 14., "Old": 20., "Sneaking": 25.},
          "Lift the hands and bend the elbows more during each step"),
    Field("weight", "Weight", "%", (0., 100.), 0., "Pace", 2,
          {"Tired": 20., "Carrying": 95.}, "Bring both hands up and forward to support a load. From 50 % they carry a crate"),
    Field("mood", "Mood", "choice", ("Neutral", "Bright", "Subdued"), "Neutral", "Pace", 2,
          {"Tired": "Subdued", "Hurried": "Bright"}, "Raise the chin or lower the gaze"),
    Field("lead", "Lead Hand", "choice", ("Even", "Left", "Right"), "Even", "Pace", 2,
          {"Old": "Right"}, "Bring one hand farther forward"),
    Field("variation", "Variation", "count", (0, 99), 0, "Pace", 2,
          {"Sneaking": 5}, "Choose a repeatable rhythm for small movements of the head"),
    Field("stride", "Stride", "%", (80., 112.), 100., "Steps", 3,
          {}, "Change step length while keeping the same travel time", hard=(60., 130.)),
    Field("roll", "Foot Roll", "%", (0., 100.), 50., "Steps", 3,
          {"Sneaking": 20., "Old": 30.}, "Tilt the toes during the swing, leaving ground contact intact"),
    Field("swing", "Arm Swing", "%", (0., 140.), 100., "Posture", 3,
          {"Tired": 65., "Old": 55., "Carrying": 12., "Sneaking": 40.}, "Scale the reach of each swinging arm", hard=(0., 200.)),
    Field("lean", "Lean", "rad", (radians(-10), radians(32)), radians(-4), "Posture", 3,
          {"Calm": radians(2.5), "Hurried": radians(10), "Tired": radians(11.5),
           "Old": radians(26), "Sneaking": radians(26)}, "Tip the upper body forward", hard=(radians(-20), radians(45))),
    Field("look", "Look", "rad", (radians(-60), radians(60)), 0., "Posture", 3,
          {"Sneaking": radians(14)}, "Turn the head to one side", hard=(radians(-80), radians(80))),
    Field("breath", "Breathing", "%", (0., 100.), 0., "Posture", 3,
          {"Hurried": 78., "Tired": 60.}, "Rock the chest gently with each breath", hard=(0., 200.)),
    Field("curl", "Wrist Curl", "rad", (radians(-32), radians(32)), 0., "Posture", 3,
          {"Carrying": radians(-15)}, "Bend both hands at the wrists", hard=(radians(-60), radians(60))),
    Field("finger_curl", "Finger Curl", "%", (0., 100.), 50., "Posture", 3,
          {"Calm": 45., "Hurried": 70., "Tired": 40., "Old": 58., "Carrying": 62., "Sneaking": 42.},
          "Curl the fingers from open (0%) through a relaxed half-closed cascade (50%) to a fist (100%)"),
    Field("arm_distance", "Arm Distance", "m", (0., 0.14), 0.020, "Posture", 3,
          {"Calm": 0.018, "Hurried": 0.045, "Tired": 0.015, "Old": 0.015, "Carrying": 0.032,
           "Sneaking": 0.018}, "Set how far the hanging arms travel outside the body and thighs"),
    Field("before", "Start Pause", "s", (0., 2.), 0., "Timing", 3,
          {"Old": 0.4}, "Hold the opening pose before the first weight shift", hard=(0., 30.)),
    Field("after", "End Pause", "s", (0., 2.), 0., "Timing", 3,
          {"Calm": 0.3}, "Hold the last pose after both feet settle", hard=(0., 30.)),
    Field("ease", "Ease", "%", (0., 100.), 50., "Timing", 3,
          {"Hurried": 28., "Calm": 72.}, "Soften the start and end of the walk"),
    Field("turn", "End Turn", "rad", (radians(-180), radians(180)), 0., "Steps", 3,
          {}, "Turn on the spot by this angle with real pivot steps"),
    Field("slope_effort", "Slope Effort", "%", (0., 150.), 100., "Terrain", 3,
          {"Tired": 130., "Old": 135., "Hurried": 85., "Calm": 90.},
          "Scale forward effort, cadence drop and push-up on stairs and slopes"),
    Field("rail_hand", "Rail Hand", "choice", ("Off", "Auto", "Left", "Right", "Thigh"), "Auto", "Terrain", 3,
          {}, "Guide one hand along a handrail or onto the thigh while climbing"),
)
TURN = (
    Field("angle", "Angle", "rad", (radians(-360), radians(360)), radians(90), "Turn", 2,
          {"Right": radians(-90), "Around": radians(180)}, "Turn left by this angle, or right if it is negative"),
    Field("speed", "Pace", "m/s", (0.20, 1.95), 1.12, "Turn", 2,
          {}, "Take the steps of the turn as quickly as at this walking speed"),
    Field("manner", "Manner", "choice", ("Regular", "Calm", "Hurried", "Tired", "Old", "Sneaking"), "Regular", "Turn", 2,
          {}, "Hold the body as in this way of walking"),
)
IDLE = (
    Field("time", "Time", "s", (0.5, 120.), 1.5, "Rest", 2,
          {}, "Stand for this long. The last movement of a person goes on until the scene ends"),
    Field("way", "Way", "choice", ("Relaxed", "Waiting", "Thinking", "Explaining", "Watching"), "Relaxed", "Rest", 2,
          {"Waiting": "Waiting", "Thinking": "Thinking", "Explaining": "Explaining", "Watching": "Watching"},
          "Choose what the person seems to be busy with"),
    Field("look", "Looking Around", "%", (0., 150.), 100., "Rest", 2,
          {"Thinking": 70., "Watching": 120.}, "Turn the head and the chest farther to both sides", hard=(0., 250.)),
    Field("shift", "Weight Shifts", "%", (0., 120.), 100., "Rest", 2,
          {"Watching": 70.}, "Move the weight from one leg to the other", hard=(0., 150.)),
    Field("breath", "Breathing", "%", (0., 200.), 100., "Rest", 2,
          {}, "Raise the chest and the shoulders with each breath", hard=(0., 400.)),
    Field("variation", "Variation", "count", (0, 99), 0, "Rest", 2,
          {}, "Choose another course of the same small movements"),
)
MATERIAL = (
    Field("tone", "Tone", "%", (50., 150.), 100., "Surface", 2,
          {"Fresh": 106., "Aged": 88., "Weathered": 80., "Damp": 84.},
          "Lighten or darken the material while keeping its colour balance"),
    Field("warmth", "Warmth", "%", (-100., 100.), 0., "Surface", 2,
          {}, "Shift colour temperature cooler or warmer around the engine's default colour"),
    Field("roughness", "Roughness", "%", (0., 100.), 50., "Surface", 2,
          {"Fresh": 36., "Aged": 62., "Weathered": 76., "Damp": 24.},
          "Shift the finish from satin polish toward a matte surface"),
    Field("scale", "Scale", "%", (50., 200.), 100., "Surface", 2,
          {}, "Scale grain, stone courses and weave around their real metric size"),
    Field("polish", "Varnish Polish", "%", (0., 100.), 28., "Timber", 2,
          {"Fresh": 44., "Aged": 12., "Weathered": 4., "Damp": 48.},
          "Adjust the clear cabinet varnish sheen on timber boards and panelling"),
    Field("knots", "Knots", "%", (0., 100.), 8., "Timber", 3,
          {"Fresh": 8., "Aged": 12., "Weathered": 16., "Damp": 8.},
          "Control how often dark wood knots push the growth rings aside"),
    Field("moss", "Moss", "%", (0., 100.), 54., "Bark", 2,
          {"Fresh": 18., "Aged": 68., "Weathered": 78., "Damp": 82.},
          "Grow thin damp green moss along one side of bark ridges"),
    Field("fissure_depth", "Fissure Depth", "%", (0., 100.), 94., "Bark", 2,
          {"Fresh": 72., "Aged": 96., "Weathered": 100., "Damp": 94.},
          "Deepen the dark clefts between flat-topped bark ridges"),
    Field("water_stains", "Water Stains", "%", (0., 100.), 0., "Weathering", 2,
          {"Fresh": 0., "Aged": 24., "Weathered": 52., "Damp": 78.},
          "Add vertical rainwater runoff streaks on ashlar, brick, sandstone and plaster"),
    Field("puddles", "Puddles", "%", (0., 100.), 0., "Weathering", 2,
          {"Fresh": 0., "Aged": 0., "Weathered": 18., "Damp": 84.},
          "Pool mirror-smooth rainwater puddles in the low hollows of street flagstones"),
    Field("frost", "Frost", "%", (0., 100.), 0., "Glass", 2,
          {"Fresh": 0., "Aged": 12., "Weathered": 24., "Damp": 8.},
          "Blur objects seen behind window or vessel glass with frosted diffusion"),
    Field("thickness", "Wall Thickness", "m", (0.001, 0.04), 0.004, "Glass", 2,
          {}, "Physical glass wall thickness in metres for raytraced refraction"),
    Field("ash", "White Ash", "%", (0., 100.), 68., "Embers", 2,
          {"Fresh": 42., "Aged": 78., "Weathered": 86., "Damp": 90.},
          "Dust fine white ash across the cooler upper crust of charred embers"),
    Field("heat", "Ember Heat", "%", (0., 200.), 100., "Embers", 2,
          {"Fresh": 140., "Aged": 76., "Weathered": 44., "Damp": 20.},
          "Control the deep orange-to-red glow inside ember cracks and undersides"),
    Field("breath", "Draft Breath", "%", (0., 100.), 40., "Embers", 3,
          {"Fresh": 50., "Aged": 30., "Weathered": 20., "Damp": 10.},
          "Modulate the slow loopable breathing swell of hearth embers"),
    Field("wear", "Wear", "%", (0., 100.), 18., "Weathering", 3,
          {"Fresh": 0., "Aged": 56., "Weathered": 85., "Damp": 32.},
          "Rub edges, soften contrast and open surface patina"),
    Field("dirt", "Dirt", "%", (0., 100.), 12., "Weathering", 3,
          {"Fresh": 0., "Aged": 42., "Weathered": 74., "Damp": 36.},
          "Collect soot and dust in recesses, mortar joints and crevices"),
    Field("wetness", "Wetness", "%", (0., 100.), 0., "Weathering", 3,
          {"Fresh": 0., "Aged": 0., "Weathered": 14., "Damp": 80.},
          "Darken porous surfaces and add a damp rain coat"),
)
LIGHT_PRESETS = ("Calm", "Day", "Evening", "Candlelight", "Street at Night", "Studio", "Moonlight")
LIGHT = (
    Field("light", "Light", "choice", LIGHT_PRESETS, "Calm", "Light", 1,
          {"Day": "Day", "Evening": "Evening", "Candlelight": "Candlelight",
           "Street at Night": "Street at Night", "Studio": "Studio", "Moonlight": "Moonlight"},
          "Choose the lighting preset; Calm matches the engine's flat calm light"),
    Field("light_strength", "Strength", "%", (20., 250.), 100., "Light", 2,
          {"Day": 100., "Evening": 100., "Candlelight": 100.,
           "Street at Night": 100., "Studio": 100., "Moonlight": 100.},
          "Scale the key, sky and practical light intensity for this preset"),
    Field("light_warmth", "Warmth", "%", (0., 100.), 52., "Light", 2,
          {"Day": 48., "Evening": 82., "Candlelight": 95.,
           "Street at Night": 76., "Studio": 44., "Moonlight": 10.},
          "Shift light colour temperature from cold moonlight (0 %, ~9000 K) to warm candle amber (100 %, ~1900 K)"),
    Field("light_direction", "Direction", "rad", (radians(-180), radians(180)), -0.609375, "Light", 2,
          {"Day": radians(54), "Evening": radians(-62), "Candlelight": -0.609375,
           "Street at Night": -0.609375, "Studio": radians(-46), "Moonlight": radians(36)},
          "Turn the main sun, moon or studio key light around the scene"),
    Field("light_shadow_softness", "Shadow Softness", "%", (0., 100.), 45., "Light", 2,
          {"Day": 12., "Evening": 22., "Candlelight": 55.,
           "Street at Night": 48., "Studio": 82., "Moonlight": 16.},
          "Adjust shadow penumbra from crisp sunlight to broad studio softboxes"),
    Field("light_fill", "Fill", "%", (0., 150.), 100., "Light", 2,
          {"Day": 100., "Evening": 85., "Candlelight": 35.,
           "Street at Night": 45., "Studio": 110., "Moonlight": 48.},
          "Control sky and room shadow fill relative to the main light"),
    Field("light_time_of_day", "Time of Day", "%", (0., 100.), 50., "Light", 2,
          {"Day": 54., "Evening": 76., "Candlelight": 90.,
           "Street at Night": 94., "Studio": 50., "Moonlight": 4.},
          "Position along the 24-hour sky cycle (0 % midnight, 50 % noon, 75 % evening sunset)"),
)
LOOK = (
    Field("outline", "Outlines", "bool", (False, True), True, "Look", 2,
          {}, "Draw dark outlines around everything in the finished picture"),
    Field("flame_shadows", "Flame Shadows", "bool", (False, True), True, "Look", 2,
          {"As Film": False}, "Cast soft shadows from each flame instead of shadowless fills"),
    Field("light_between_surfaces", "Light Between Surfaces", "bool", (False, True), True, "Look", 2,
          {"As Film": False}, "Bounce indirect light and screen-space reflections between surfaces"),
    Field("rain_on_panes", "Rain on Panes", "bool", (False, True), False, "Look", 2,
          {"Stormy": True}, "Draw animated raindrops and running trails on window panes"),
    Field("velvet_wool_sheen", "Velvet & Wool Sheen", "bool", (False, True), True, "Look", 2,
          {"As Film": False}, "Add grazing pile sheen to velvet and wool cloth"),
    Field("varnish_and_leather", "Varnish & Leather", "bool", (False, True), True, "Look", 2,
          {"As Film": False}, "Add clear varnish coat to timber boards, furniture and leather"),
    Field("stone_relief", "Stone Relief", "bool", (False, True), True, "Look", 2,
          {"As Film": False}, "Use real millimetre stone and grain depth instead of pixel-scaled relief"),
    Field("outline_width", "Outline Width", "px", (0.5, 6.), 1.95, "Finish", 3,
          {}, "Draw the outlines this many pixels wide", hard=(0.1, 30.)),
    Field("outline_colour", "Outline Colour", "rgb", RGB, (0.027, 0.019, 0.016), "Finish", 3,
          {}, "Tint the outlines"),
    Field("finish_line", "Rim Line", "bool", (False, True), True, "Finish", 3,
          {}, "Draw a soft rim contour line on the nearer surface"),
    Field("finish_line_strength", "Line Strength", "%", (0., 100.), 20., "Finish", 3,
          {}, "Adjust visibility of the compositor rim contour line"),
    Field("finish_contact", "Contact Shade", "bool", (False, True), True, "Finish", 3,
          {}, "Darken tight depth creases where surfaces meet"),
    Field("finish_contact_strength", "Contact Strength", "%", (0., 50.), 7., "Finish", 3,
          {}, "Adjust strength of the compositor crease contact shade"),
    Field("finish_tone_curve", "Tone Curve", "bool", (False, True), True, "Finish", 3,
          {}, "Bend bright highlights smoothly without shifting hue"),
    Field("finish_highlight_cap", "Highlight Cap", "%", (55., 100.), 90., "Finish", 3,
          {}, "Upper limit of the hue-preserving highlight shoulder"),
)
TABLES = {"bookcase": BOOKCASE, "person": PERSON, "walk": WALK, "turn": TURN, "idle": IDLE}
OPTION_TABLES = {**TABLES, "material": MATERIAL, "light": LIGHT, "look": LOOK}
DEFAULTS = {"bookcase": "Classic", "person": "Classic", "walk": "Regular", "turn": "Left", "idle": "Relaxed", "material": "Default", "light": "Calm", "look": "Better"}
LABELS = {"bookcase": "Bookcase", "person": "Person", "walk": "Walk", "turn": "Turn", "idle": "Idle", "material": "Material", "light": "Light", "look": "Look"}
OBJECTS = {}


def register_objects(specs):
    for spec in specs:
        OBJECTS[spec.kind] = spec
        TABLES[spec.kind] = spec.fields
        OPTION_TABLES[spec.kind] = spec.fields
        DEFAULTS[spec.kind] = spec.default_preset
        LABELS[spec.kind] = spec.label


def presets(kind):
    return tuple(dict.fromkeys([DEFAULTS[kind]] + [p for f in OPTION_TABLES[kind] for p in f.presets]))


def preset(kind, name=None):
    if name and name not in presets(kind):
        raise ValueError("Unknown preset")
    return {f.name: f.presets.get(name, f.default) for f in OPTION_TABLES[kind]}


def validate(kind, values):
    if kind not in OPTION_TABLES or not isinstance(values, dict) or values.keys() != preset(kind).keys():
        raise ValueError("Settings do not match the selected part")
    for f in OPTION_TABLES[kind]:
        v = values[f.name]
        if f.unit in ('choice', 'bool'):
            valid = type(v) is type(f.default) and v in f.limits
        else:
            items = v if f.unit == 'rgb' else [v]
            lo, hi = f.hard or f.limits
            valid = (isinstance(items, (tuple, list)) and len(items) == (3 if f.unit == 'rgb' else 1)
                     and all(type(x) in (float, int) and isfinite(x) and lo <= x <= hi for x in items)
                     and (f.unit != 'count' or type(v) is int))
        if not valid:
            raise ValueError(f"Invalid {f.label} ({f.unit})")
    return values


def mix(kind, a, b, amount):
    validate(kind, a)
    validate(kind, b)
    result = {}
    for f in OPTION_TABLES[kind]:
        x, y = a[f.name], b[f.name]
        if f.unit in ('choice', 'bool'):
            v = y if amount >= 0.5 else x
        elif f.unit == 'rgb':
            lo, hi = f.hard or f.limits
            v = tuple(min(hi, max(lo, j if amount >= 1 else (i if amount <= 0 else i + (j - i) * amount)))
                      for i, j in zip(x, y))
        else:
            lo, hi = f.hard or f.limits
            v = y if amount >= 1 else (x if amount <= 0 else min(hi, max(lo, x + (y - x) * amount)))
            if f.unit == 'count':
                v = round(v)
        result[f.name] = v
    return validate(kind, result)


def encode(kind, name, values):
    return json.dumps(dict(version=1, kind=kind, name=name, values=validate(kind, values)),
                      ensure_ascii=False, allow_nan=False, indent=2)


def decode(kind, text):
    doc = json.loads(text)
    if (not isinstance(doc, dict) or doc.keys() != {'version', 'kind', 'name', 'values'}
            or doc['version'] != 1 or doc['kind'] != kind or not isinstance(doc['name'], str)
            or not doc['name'].strip() or len(doc['name']) > 48):
        raise ValueError("Choose a version 1 preset for this part")
    if not isinstance(doc['values'], dict):
        raise ValueError("Choose a version 1 preset for this part")
    return doc['name'], validate(kind, {**preset(kind), **doc['values']})  # settings that came later keep their default


from .objects_seating import build_seating_specs  # noqa: E402
from .objects_tables_storage import build_tables_storage_specs  # noqa: E402
from .objects_lighting import build_lighting_specs  # noqa: E402
from .objects_vessels import build_vessels_specs  # noqa: E402
from .objects_openings import build_openings_specs  # noqa: E402
from .objects_books_writing import build_books_writing_specs  # noqa: E402
from .objects_devices_screens import build_devices_screens_specs  # noqa: E402
from .objects_instruments_clocks import build_instruments_clocks_specs  # noqa: E402
from .objects_props_indoor import build_props_indoor_specs  # noqa: E402
from .objects_arch import build_arch_specs  # noqa: E402
from .objects_outdoor import build_outdoor_specs  # noqa: E402
from .objects_terrain import build_terrain_specs  # noqa: E402
from .objects_vehicles_railways import build_vehicles_railways_specs  # noqa: E402
register_objects(build_seating_specs(Field))
register_objects(build_tables_storage_specs(Field))
register_objects(build_lighting_specs(Field))
register_objects(build_vessels_specs(Field))
register_objects(build_openings_specs(Field))
register_objects(build_books_writing_specs(Field))
register_objects(build_devices_screens_specs(Field))
register_objects(build_instruments_clocks_specs(Field))
register_objects(build_props_indoor_specs(Field))
register_objects(build_arch_specs(Field))
register_objects(build_outdoor_specs(Field))
register_objects(build_terrain_specs(Field))
register_objects(build_vehicles_railways_specs(Field))
