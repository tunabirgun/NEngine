# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify real-lumen lamp auditing and clamping against engine/core/light_sources.py."""
from math import cos, radians
from pathlib import Path
import sys

import bpy

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.engine.core.light_sources import LIGHT_SOURCES
from nengine.scene.lighting import audit_lamp_lumens, spot_sphere_share


def _add_light(scene, name, kind, energy, color=(1., 1., 1.), spot_deg=60.):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = color
    if kind == 'SPOT':
        data.spot_size = radians(spot_deg)
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # 1. Spot solid-angle sphere share vs point full sphere.
    pt = _add_light(scene, 'HallLamp', 'POINT', energy=10.0, color=(1., 1., 1.))
    assert spot_sphere_share(pt.data) == 1.0
    sp = _add_light(scene, 'SpotLamp', 'SPOT', energy=20.0, color=(1., 1., 1.), spot_deg=90.0)
    expected_share = (1.0 - cos(radians(45.0))) / 2.0
    assert abs(spot_sphere_share(sp.data) - expected_share) < 1e-6

    # 2. Over-bright street flood and dim candle + skipped sun and water glint.
    street = _add_light(scene, 'StreetMast_01', 'POINT', energy=2000.0, color=(1., .8, .5))
    candle = _add_light(scene, 'TableCandle', 'POINT', energy=0.01, color=(1., .7, .3))
    sun = _add_light(scene, 'DaySun', 'SUN', energy=5.0)
    glint = _add_light(scene, 'SeaGlint', 'POINT', energy=5000.0)
    glint['ne_water_glint'] = True

    kinds = [
        (r'^StreetMast', 'sodium_high', 2),
        (r'Candle$', 'beeswax_candle', 1),
    ]
    max_overrides = {'sodium_high': 12000.0}

    # Check report-only mode (limit=False) flags OVER without altering energy.
    before_street = street.data.energy
    report = audit_lamp_lumens(
        scene, scale=10.0, kinds=kinds, default_kind=('led_warm', 1),
        max_lumens=max_overrides, limit=False,
    )
    by_name = {row[0]: row for row in report}
    assert set(by_name) == {'HallLamp', 'SpotLamp', 'StreetMast_01', 'TableCandle'}
    assert 'DaySun' not in by_name and 'SeaGlint' not in by_name
    assert by_name['StreetMast_01'][5] == 'OVER'
    assert street.data.energy == before_street
    assert by_name['TableCandle'][5] == 'low'

    # Check clamping mode (limit=True) lowers over-bright lamps to exact catalogue cap.
    clamped = audit_lamp_lumens(
        scene, scale=10.0, kinds=kinds, default_kind=('led_warm', 1),
        max_lumens=max_overrides, limit=True,
    )
    by_name2 = {row[0]: row for row in clamped}
    assert by_name2['StreetMast_01'][1] == 'sodium_high'
    assert by_name2['StreetMast_01'][4] == 24000
    assert by_name2['StreetMast_01'][5] == 'LOWERED'
    assert abs(street.data['ne_lumens'] - 24000.0) < 1e-3
    assert street.data['ne_lamp'] == 'sodium_high'
    assert street.data.energy < before_street

    # Spot lamp lumens account for its cone fraction of the full sphere.
    expected_spot_lm = 20.0 * 683.0 / 10.0 * expected_share
    assert abs(sp.data['ne_lumens'] - expected_spot_lm) < 1e-3
    assert sp.data['ne_lamp'] == 'led_warm'
    assert by_name2['SpotLamp'][5] == ''

    # Re-running after clamping lowers nothing further.
    second = audit_lamp_lumens(
        scene, scale=10.0, kinds=kinds, default_kind=('led_warm', 1),
        max_lumens=max_overrides, limit=True,
    )
    assert all(row[5] != 'LOWERED' for row in second)

    # Validation guards.
    for bad in (
        lambda: audit_lamp_lumens(scene, scale=0.0),
        lambda: audit_lamp_lumens(scene, default_kind=('unknown_lamp', 1)),
        lambda: audit_lamp_lumens(scene, kinds=[(r'.*', 'sun', 1)]),
    ):
        try:
            bad()
        except ValueError:
            pass
        else:
            raise AssertionError('Expected ValueError')

    assert LIGHT_SOURCES.led_warm.lumensRange[1] > 0
    print('PASS lamp_lumens audit, spot share and catalogue clamping')


if __name__ == '__main__':
    main()
