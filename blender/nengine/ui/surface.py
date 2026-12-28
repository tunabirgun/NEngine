# SPDX-License-Identifier: GPL-3.0-or-later
"""Materials and light, chosen by picture. Names, explanations and presets come from the tables in `options`."""
import re

import bpy
from bpy import props

from .. import own
from ..options import LIGHT_PRESETS, MATERIAL_CATALOG
from ..library import LUMENS_PER_WATT
from ..scene.lighting import in_lumens, remove_light_preset
from ..scene.materials import SPECS, material
from . import settings, work
from .add import MOST, draw_pictures, picture

GROUPS = {  # label: the families of the catalogue that belong to it
    'Wood': ('wood', 'planks', 'wainscot', 'bark', 'bamboo'),
    'Stone & Plaster': ('masonry', 'stone', 'terrazzo', 'marble', 'plaster'),
    'Metal': ('metal',),
    'Cloth & Leather': ('cloth', 'leather'),
    'Paper & Wax': ('paper', 'translucent'),
    'Glass': ('glass',),
    'Glowing': ('emitter',),
    'Paint & Rubber': ('neutral',),
}
TABLE = {g: [(k, m.label) for k, m in MATERIAL_CATALOG.items() if m.family in families] for g, families in GROUPS.items()}


def material_name(mat):
    """What the material is called in the lists: its part, as in Top Timber, or its name in the catalogue."""
    name = re.sub(r'\.\d{3,}$', '', mat.name).removeprefix('swatch.')
    if name in MATERIAL_CATALOG:
        return MATERIAL_CATALOG[name].label
    if ' ' in name:
        return name if 'ne_material' in mat else mat.name  # the user's own names stay as they are
    return re.sub(r'(?<=[a-z])(?=[A-Z])|[._]', ' ', name).title()


def own_choices(obj):
    """Names of the materials that the user gave to parts of the object."""
    return list(dict.fromkeys(material_name(m) for o in (obj, *obj.children) if o.type == 'MESH' for m in o.data.materials if m and 'ne_chosen' in m))


def meshes(context):
    """The selected meshes, the active one first."""
    first = context.active_object
    if first is None or first.type != 'MESH':
        return []
    return [o for o in dict.fromkeys([first, *context.selected_objects]) if o.type == 'MESH' and o.is_editable and o.data.is_editable]


class NENGINE_OT_material(bpy.types.Operator):
    """Give the chosen slot of the selected objects another material"""
    bl_idname = 'nengine.material'
    bl_label = 'Choose Material'
    bl_options = {'REGISTER', 'UNDO'}
    bl_property = 'name'

    name: props.EnumProperty(name='Material', items=[(k, m.label, m.description) for k, m in MATERIAL_CATALOG.items()])

    @classmethod
    def poll(cls, context):
        return bool(meshes(context)) and work.running is None

    @classmethod
    def description(cls, context, properties):
        return MATERIAL_CATALOG[properties.name].description if properties.is_property_set('name') else cls.__doc__

    def invoke(self, context, event):
        if self.properties.is_property_set('name'):
            return self.execute(context)
        context.window_manager.invoke_search_popup(self)
        return {'FINISHED'}

    def execute(self, context):
        glow = SPECS[self.name].emissive_strength * (1 if in_lumens(context.scene) else LUMENS_PER_WATT)
        mat = material(self.name, label=MATERIAL_CATALOG[self.name].label, emissive_strength=glow)
        mat['ne_chosen'] = True  # no setting of the object may replace it
        for obj in meshes(context):
            old = obj.active_material
            obj.active_material = mat
            settings.follow_look(context.scene, obj)
            own.let_go(old, remove=True)
        return {'FINISHED'}


class NENGINE_OT_own_light(bpy.types.Operator):
    """Take these lamps away and bring back the surroundings and the exposure from before"""
    bl_idname = 'nengine.own_light'
    bl_label = 'Own Lamps Only'
    bl_options = {'UNDO'}

    @classmethod
    def poll(cls, context):
        return settings.follows(context.scene, 'light')

    def execute(self, context):
        remove_light_preset(context.scene)
        settings.forget(context.scene, 'light')
        return {'FINISHED'}


def _choose_light(layout, text, key):
    scene, name = bpy.context.scene, key.removeprefix('light ')
    on = settings.follows(scene, 'light') and scene.ne_light.light == name
    op = layout.operator('nengine.choose', text=text, emboss=on, depress=on)
    op.kind, op.choice = 'light', name


def _choose_material(layout, text, key):
    layout.operator('nengine.material', text=text, emboss=False).name = key.removeprefix('material ')


class NENGINE_PT_choose_light(bpy.types.Panel):
    """Choose lamps, sky and exposure together by picture"""
    bl_label = 'Light'
    bl_space_type, bl_region_type, bl_options, bl_ui_units_x = 'VIEW_3D', 'HEADER', {'INSTANCED'}, 25

    def draw(self, context):
        layout = self.layout
        draw_pictures(layout, [('light '+name, name) for name in LIGHT_PRESETS], _choose_light)
        layout.context_string_set('ne_kind', 'light')
        layout.menu('NENGINE_MT_presets', text='Own Presets', icon='PRESET')


class NENGINE_PT_choose_material(bpy.types.Panel):
    """Choose another material by picture, for the chosen slot of the selected objects"""
    bl_label = 'Material'
    bl_space_type, bl_region_type, bl_options, bl_ui_units_x = 'VIEW_3D', 'HEADER', {'INSTANCED'}, 33

    def draw(self, context):
        wm, layout = context.window_manager, self.layout
        layout.prop(wm, 'ne_find', text='', icon='VIEWZOOM', placeholder='Search Materials')
        split = layout.split(factor=0.24)
        side = split.column()
        side.enabled = not wm.ne_find
        side.prop(wm, 'ne_group_material', expand=True)
        items = found(wm.ne_find) if wm.ne_find else TABLE[wm.ne_group_material]
        if not items:
            split.label(text='Nothing of that name here')
            return
        column = split.column()
        draw_pictures(column, [('material '+k, label) for k, label in items[:MOST]], _choose_material)
        if len(items) > MOST:
            column.label(text=f'{len(items)-MOST} more. Type another word to find them')


class NENGINE_MT_light(bpy.types.Menu):
    bl_label = 'Light'

    def draw(self, context):
        for name in LIGHT_PRESETS:
            op = self.layout.operator('nengine.choose', text=name, icon_value=picture('light '+name))
            op.kind, op.choice = 'light', name


def found(query):
    """Materials with every word of the query in their name, group or explanation."""
    return [(k, label) for group, items in TABLE.items() for k, label in items
            if all(w in f'{label} {group} {MATERIAL_CATALOG[k].description}'.casefold() for w in query.casefold().split())]


CLASSES = NENGINE_OT_material, NENGINE_OT_own_light, NENGINE_PT_choose_light, NENGINE_PT_choose_material, NENGINE_MT_light


def register():
    bpy.types.WindowManager.ne_group_material = props.EnumProperty(name='Material', items=[(g, g, '') for g in TABLE], options={'SKIP_SAVE'})


def unregister():
    del bpy.types.WindowManager.ne_group_material
