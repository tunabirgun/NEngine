# SPDX-License-Identifier: GPL-3.0-or-later
import sys
import types
from pathlib import Path

import bpy
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.ui import motion_library as ui

calls = []
backend = types.ModuleType('nengine.scene.motion_library')
backend.search_motions = lambda folder, query, category, movement: [
    {'id': f'CMU:{i}', 'title': f'Clip {i}', 'category': 'walk', 'source': 'CMU'} for i in range(2501)
    if query in str(i) and (not category or category == 'walk')]
backend.add_motion = lambda folder, key, **kwargs: calls.append((folder, key, kwargs))
sys.modules['nengine.scene.motion_library'] = backend
ui.register()
try:
    settings = bpy.context.scene.ne_motion_library
    settings.folder = '//motions'
    assert bpy.ops.nengine.search_motions() == {'FINISHED'}
    assert len(ui._results) == 2501
    assert bpy.ops.nengine.pick_motion() == {'FINISHED'}
    assert 0 <= settings.pick < len(ui._results) and settings.page == 1 + settings.pick // 20
    assert not calls
    settings.page = 3
    settings.hair = 'bob'
    settings.face = 'goatee'
    settings.glasses = True
    settings.outfit = 'cardigan'
    settings.paired = False
    for height in (1.4, 1.72, 2.15):
        settings.height = height
        assert ui._appearance(settings)['height'] == height
    assert settings.flat_floor
    settings.flat_floor = False
    assert settings.free_wrists
    settings.free_wrists = False
    assert bpy.ops.nengine.add_library_motion(key='CMU:10', source='CMU') == {'FINISHED'}
    assert calls[-1][1] == 'CMU:10' and calls[-1][2]['hair'] == 'bob' and not calls[-1][2]['paired']
    assert not calls[-1][2]['flat_floor']
    assert not calls[-1][2]['free_wrists']
    settings.query = '123'
    assert bpy.ops.nengine.pick_motion() == {'CANCELLED'}
    assert bpy.ops.nengine.search_motions() == {'FINISHED'}
    assert settings.pick == -1
    assert settings.page == 1 and len(ui._results) > 0 and all('123' in x['id'] for x in ui._results)
    settings.category = 'other'
    assert bpy.ops.nengine.search_motions() == {'FINISHED'} and not ui._results
finally:
    ui.unregister()
print('Motion library UI tests passed')
