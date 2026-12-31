# SPDX-License-Identifier: GPL-3.0-or-later
"""Generic specification and option mapping shared by all adjustable library objects."""
from dataclasses import dataclass, field
import json
from math import ceil, floor
from pathlib import Path
from typing import Callable


WOOD_TO_JS = {
    'Oak': 'oak',
    'Walnut': 'walnut',
    'Mahogany': 'mahogany',
    'Ebony': 'ebony',
    'Pine': 'pine',
    'Bamboo': 'bamboo',
    'Vermilion Lacquer': 'ember.shaded',
}

METAL_TO_JS = {
    'Chrome': 'chrome',
    'Stainless': 'stainless',
    'Steel': 'steel',
    'Brass': 'brass',
    'Dark Bronze': 'bronzeDark',
    'Cast Iron': 'castIron',
    'Silver': 'silver',
}

COVER_TO_JS = {
    'Leather': 'leather',
    'Velvet': 'velvet',
    'Wool Twill': 'woolTwill',
    'Linen': 'linen',
    'Oxblood': 'bookOxblood',
    'Olive': 'bookOlive',
    'Navy Slate': 'bookSlate',
    'Parchment': 'parchment',
    'Ivory': 'ivory',
    'Slate': 'slate',
    'Umber': 'umber',
    'Ochre': 'ochre',
    'Charcoal': 'charcoal',
    'Ember': 'ember',
    'Taupe': 'taupe',
    'Espresso': 'espresso',
    'Indigo': 'accent.shaded',
    'Sky Blue': 'accent',
}

STONE_TO_JS = {
    'Statuary Marble': 'statuary',
    'Limestone': 'limestone',
    'Travertine': 'travertine',
    'Sandstone': 'sandstone',
    'Concrete': 'concrete',
    'Pale Terrazzo': 'terrazzoPale',
}

FINISH_TO_JS = {**WOOD_TO_JS, **METAL_TO_JS, **COVER_TO_JS, **STONE_TO_JS}


@dataclass(frozen=True)
class ObjectSpec:
    """Declarative link between a part's Field table and its translated library builder."""

    kind: str
    label: str
    home: str
    subgroup: str
    route: str
    factory: str
    default_preset: str
    fields: tuple
    to_js: Callable
    measure: dict = field(default_factory=dict)
    sources: tuple = ()
    allow_floating: tuple = ()
    post_build: Callable | None = None
    api_calls: Callable | None = None
    origin: str = 'floor'
    group_tag: str = 'seating'
    allow_open: tuple = ()
    allow_joinery: tuple = ()
    skip_interpenetration: bool = False


def _safe_dim_limits(base_dim, scale_lo, scale_hi):
    """Millimetre-rounded limits strictly inside the builder's valid scaleRange."""
    lo = ceil(base_dim * scale_lo * 1000.0 + 0.25) / 1000.0
    hi = floor(base_dim * scale_hi * 1000.0 - 0.25) / 1000.0
    return round(lo, 3), round(hi, 3)


def _with_default(choices, default):
    return choices if default in choices else (default, *choices)


def resolve_js_call(spec, values):
    """Return plain JSON-safe (opts, materials, api) dicts for calling the engine builder."""
    raw = spec.to_js(values)
    if isinstance(raw, tuple):
        opts = dict(raw[0])
        materials = dict(raw[1]) if len(raw) > 1 and raw[1] else {}
        api = dict(raw[2]) if len(raw) > 2 and raw[2] else {}
    else:
        opts, materials, api = dict(raw), {}, {}
    if spec.api_calls is not None:
        calls = [(m, list(a) if isinstance(a, tuple) else a) for m, a in spec.api_calls(values)]
        methods = [m for m, _ in calls]
        if len(methods) != len(set(methods)) or any(m in api for m in methods):
            api = [[m, a] for m, a in api.items()] + [[m, a] for m, a in calls]
        else:
            for m, a in calls:
                api[m] = a
    return opts, materials, api


def export_cases(specs, presets_fn, preset_fn, path):
    """Write every builder's default, presets, and field limits to JSON for JS comparison."""
    cases = []
    for spec in specs:
        default_vals = preset_fn(spec.kind)
        seen = set()

        def add(tag, vals):
            opts, materials, api = resolve_js_call(spec, vals)
            key = json.dumps([opts, materials, api], sort_keys=True)
            if key in seen and tag != 'default':
                return
            seen.add(key)
            cases.append({
                'kind': spec.kind,
                'factory': spec.factory,
                'tag': tag,
                'opts': opts,
                'materials': materials,
                'api': api,
            })

        add('default', default_vals)
        for name in presets_fn(spec.kind):
            if name != spec.default_preset:
                add(f'preset:{name}', preset_fn(spec.kind, name))
        for f in spec.fields:
            if f.extra:
                continue
            if f.unit in ('choice', 'bool'):
                ends = (f.limits[0], f.limits[-1])
            elif f.unit == 'rgb':
                ends = ((f.limits[0],) * 3, (f.limits[1],) * 3)
            else:
                ends = (f.limits[0], f.limits[1])
            add(f'min:{f.name}', {**default_vals, f.name: ends[0]})
            add(f'max:{f.name}', {**default_vals, f.name: ends[1]})
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(cases, indent=2) + '\n', encoding='utf-8')
    return cases
