# SPDX-License-Identifier: GPL-3.0-or-later
"""Everything that can be added, by category: with pictures in the sidebar, as menus under Shift A and in the search.

All of it is made from the table of objects. A category appears as soon as it has something in it.
"""
from pathlib import Path
from textwrap import wrap

import bpy
import bpy.utils.previews
from bpy import props

from ..options import LABELS, OBJECTS, presets
from ..options.animation import new_person
from ..options.builder import new_object, target_collection
from ..options.models import new_case
from ..options.movements import MOVEMENTS
from ..scene.drinks import DRINKS, drink_label
from ..scene.drinkware import VESSELS, add_vessel, capacity_ml
from . import settings, work

CATEGORIES = {  # label: icon and the beginnings of `home` that belong to it. The longest one counts
    'Furniture': ('HOME', 'Furniture'),
    'Props': ('MESH_MONKEY', 'Props'),
    'Tools & Devices': ('TOOL_SETTINGS', 'Props/Tools', 'Props/Phones', 'Props/Clocks'),
    'Lamps & Fire': ('LIGHT', 'Lighting'),
    'Rooms': ('SNAP_VOLUME', 'Rooms'),
    'Outdoors': ('OUTLINER_OB_FORCE_FIELD', 'Outdoors'),
    'Vehicles & Rails': ('AUTO', 'Outdoors/Vehicles', 'Outdoors/Trains'),
}
COLUMNS, WIDTH, MOST = 5, 13, 25  # pictures in a row, letters in a line below them, pictures at once
_pictures = None


def picture(kind):
    if not _pictures or kind not in _pictures:
        return 0
    _pictures[kind].image_size[:]  # reads the file now. Otherwise a menu stays empty until the mouse moves
    return _pictures[kind].icon_id


def _table():
    """{category: {group: [(kind, label), ...]}}"""
    out = {c: {} for c in CATEGORIES}
    out['Furniture']['Bookcases & Shelves'] = [('bookcase', 'Bookcase')]
    ends = sorted(((start, c) for c, (_, *starts) in CATEGORIES.items() for start in starts), key=lambda e: -len(e[0]))
    for kind, spec in OBJECTS.items():
        category = next((c for start, c in ends if spec.home.startswith(start)), 'Props')
        out[category].setdefault(spec.subgroup, []).append((kind, spec.label))
    return {c: groups for c, groups in out.items() if groups}


TABLE = _table()


def matches(kind, label, query):
    """Every word of the query must be in the name, the place or the presets of the object."""
    spec = OBJECTS.get(kind)
    text = ' '.join((label, spec.home if spec else 'Furniture', spec.subgroup if spec else 'Bookcases & Shelves', *presets(kind))).casefold()
    return all(word in text for word in query.casefold().split())


def found(query, categories=TABLE):
    people = [('person', 'Person')] if categories is TABLE and all(w in 'person people human figure' for w in query.casefold().split()) else []
    return people + [(k, label) for c in categories for items in TABLE[c].values() for k, label in items if matches(k, label, query)]


class NENGINE_OT_sea(bpy.types.Operator):
    """Add an animated water patch at the cursor with editable wave shapes"""
    bl_idname = 'nengine.sea'
    bl_label = 'Animated Sea'
    bl_options = {'REGISTER', 'UNDO'}

    preset: props.EnumProperty(name='Water', items=[('ocean', 'Ocean', 'Open water with crossing swell'),
                                                   ('harbour', 'Harbour', 'Light chop and a low swell')])
    width: props.FloatProperty(name='Width', subtype='DISTANCE', default=24, min=.1)
    length: props.FloatProperty(name='Length', subtype='DISTANCE', default=18, min=.1)
    seconds: props.FloatProperty(name='Seconds', default=8, min=.1, max=300)
    resolution: props.IntProperty(name='Cells per Side', default=96, min=8, max=384)
    seed: props.IntProperty(name='Variation', default=1, min=0, max=999)

    @classmethod
    def poll(cls, context):
        return bool(context.mode == 'OBJECT' and context.collection and context.collection.is_editable
                    and work.running is None)

    def execute(self, context):
        from ..scene.sea import bake_sea
        try:
            obj = bake_sea(preset=self.preset, width=self.width, length=self.length,
                           seconds=self.seconds, resolution=self.resolution, seed=self.seed,
                           scene=context.scene, collection=context.collection)
        except ValueError as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        settings.select(context, obj)
        return {'FINISHED'}


class NENGINE_OT_vessel(bpy.types.Operator):
    """Place an editable cup or carafe at the cursor, empty or filled by volume"""
    bl_idname = 'nengine.vessel'
    bl_label = 'Cup or Carafe'
    bl_options = {'REGISTER', 'UNDO'}

    kind: props.EnumProperty(name='Vessel', items=[
        (key, form.label, f'{capacity_ml(key):.0f} mL below the lip') for key, form in VESSELS.items()])
    fluid: props.EnumProperty(name='Drink', default='espresso',
                              items=[(key, drink_label(key), '') for key in DRINKS])
    fill: props.FloatProperty(name='Fill', subtype='FACTOR', default=.72, min=0., max=1.,
                              description='Fraction of usable volume. Set to zero for an empty vessel')

    @classmethod
    def poll(cls, context):
        return bool(context.mode == 'OBJECT' and context.collection and context.collection.is_editable
                    and work.running is None)

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self, width=320)

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.prop(self, 'kind')
        row = layout.row()
        row.enabled = self.fill > 0
        row.prop(self, 'fluid')
        layout.prop(self, 'fill', slider=True)
        capacity = capacity_ml(self.kind)
        layout.label(text=f'{self.fill * capacity:.1f} mL of {capacity:.1f} mL')

    def execute(self, context):
        obj = add_vessel(self.kind, fluid=self.fluid, fill=self.fill,
                         location=context.scene.cursor.location, collection=context.collection)
        settings.select(context, obj)
        return {'FINISHED'}


class NENGINE_OT_add(bpy.types.Operator):
    """Place an adjustable model at the 3D cursor"""
    bl_idname = 'nengine.add'
    bl_label = 'Add Model'
    bl_options = {'UNDO'}

    kind: props.EnumProperty(items=[(k, LABELS[k], '') for k in ('bookcase', 'person', *OBJECTS)])
    movement: props.EnumProperty(items=[(k, LABELS[k], '') for k in MOVEMENTS], default='idle', options={'SKIP_SAVE'},
                                 description='What a new person does first')

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and work.running is None

    @classmethod
    def description(cls, context, properties):
        label = LABELS[properties.kind]
        return f'Place {"an" if label[0] in "AEIOU" else "a"} {label} at the 3D cursor. Everything about it can be changed afterwards'

    def execute(self, context):
        if self.kind == 'person':
            obj = new_person(context, self.movement)
            settings.show_step(obj)
        elif self.kind == 'bookcase':
            obj = new_case(context.collection, context.scene.cursor.location)
        else:
            obj = new_object(self.kind, target_collection(context, OBJECTS[self.kind].home), context.scene.cursor.location)
        settings.note(obj, self.kind)
        settings.follow_look(context.scene, obj)
        settings.select(context, obj)
        return {'FINISHED'}


def _add(layout, text, kind):
    layout.operator('nengine.add', text=text, emboss=False).kind = kind


def draw_pictures(layout, items, button=_add):
    """A picture for each (key, label), and below it the label as a `button(layout, text, key)`."""
    grid = layout.grid_flow(row_major=True, columns=COLUMNS, even_columns=True, even_rows=False, align=False)
    for kind, label in items:
        cell = grid.column(align=True)
        icon = picture(kind)
        if icon:
            cell.template_icon(icon, scale=3.6)
        else:
            row = cell.row()
            row.alignment = 'CENTER'
            row.scale_y = 2.0
            row.label(text='', icon='MESH_CUBE')
        for line in wrap(label, WIDTH):
            row = cell.row()
            row.scale_y = 0.8
            button(row, line, kind)
    for _ in range(-len(items) % COLUMNS if len(items) < COLUMNS else 0):
        grid.label(text='')


def _popover(category):
    def draw(self, context):
        wm = context.window_manager
        layout = self.layout
        layout.prop(wm, 'ne_find', text='', icon='VIEWZOOM', placeholder=f'Search {category}')
        split = layout.split(factor=0.24)
        side = split.column()
        side.enabled = not wm.ne_find
        side.prop(wm, name, expand=True)
        items = found(wm.ne_find, [category]) if wm.ne_find else TABLE[category][getattr(wm, name)]
        if not items:
            split.label(text='Nothing of that name here')
            return
        column = split.column()
        draw_pictures(column, items[:MOST])
        if len(items) > MOST:
            column.label(text=f'{len(items)-MOST} more. Type another word to find them')

    name = 'ne_group_' + str(list(CATEGORIES).index(category))
    cls = type(f'NENGINE_PT_add_{list(CATEGORIES).index(category)}', (bpy.types.Panel,), {
        '__doc__': f'Choose from {category} by picture', 'bl_label': category, 'bl_space_type': 'VIEW_3D', 'bl_region_type': 'HEADER',
        'bl_ui_units_x': 33, 'bl_options': {'INSTANCED'}, 'draw': draw})
    return cls, name


POPOVERS = {category: _popover(category) for category in TABLE}


def _menu(number, category):
    """The same category for Shift A: one menu, and one more level where it has several groups."""
    def items(entries):
        def draw(self, context):
            for kind, label in entries:
                self.layout.operator('nengine.add', text=label, icon_value=picture(kind)).kind = kind
        return draw

    groups = {f'NENGINE_MT_add_{number}_{k}': g for k, g in enumerate(TABLE[category])}
    inner = [type(name, (bpy.types.Menu,), {'bl_label': g, 'draw': items(TABLE[category][g])}) for name, g in groups.items()]

    def draw(self, context):
        for name in groups:
            self.layout.menu(name)

    return *inner, type(f'NENGINE_MT_add_{number}', (bpy.types.Menu,), {'bl_label': category, 'draw': draw})


class NENGINE_MT_add(bpy.types.Menu):
    bl_idname = 'NENGINE_MT_add'
    bl_label = 'NoeticEngine'

    def draw(self, context):
        layout = self.layout
        layout.operator('nengine.walk', text='Starter Room', icon='CUBE')
        layout.operator('nengine.add', text='Person', icon='USER').kind = 'person'
        layout.menu('NENGINE_MT_movements', text='Movement', icon='ANIM')
        layout.menu('NENGINE_MT_light', icon='LIGHT_SUN')
        layout.operator('nengine.material', text='Material...', icon='MATERIAL')
        layout.operator('nengine.sea', icon='MOD_OCEAN')
        layout.operator('nengine.vessel', icon='MESH_CYLINDER')
        layout.separator()
        for number, category in enumerate(TABLE):
            layout.menu(f'NENGINE_MT_add_{number}', icon=CATEGORIES[category][0])


def draw_add(layout, context):
    """One button for each category. A person and the room need no choice, so they are there at once."""
    grid = layout.grid_flow(row_major=True, columns=1 if work.narrow(context) else 2, even_columns=True, align=True)
    grid.operator('nengine.new_stage', text='New Scene', icon='SCENE_DATA')
    grid.operator('nengine.walk', text='Starter Room', icon='CUBE')
    grid.operator('nengine.add', text='Person', icon='USER').kind = 'person'
    grid.operator('nengine.detailed_person', icon='ARMATURE_DATA')
    grid.operator('nengine.winter_wear', icon='MOD_CLOTH')
    grid.operator('nengine.gnm_body', icon='ARMATURE_DATA')
    grid.operator('nengine.sea', icon='MOD_OCEAN')
    grid.operator('nengine.vessel', icon='MESH_CYLINDER')
    for category, (cls, _) in POPOVERS.items():
        grid.popover(cls.__name__, text=category, icon=CATEGORIES[category][0])


def _shift_a(self, context):
    self.layout.separator()
    self.layout.menu('NENGINE_MT_add', icon='MOD_BUILD')


MENUS = tuple(m for number, category in enumerate(TABLE) for m in _menu(number, category))
CLASSES = (NENGINE_OT_add, NENGINE_OT_sea, NENGINE_OT_vessel,
           *(cls for cls, _ in POPOVERS.values()), *MENUS, NENGINE_MT_add)


def register():
    global _pictures
    _pictures = bpy.utils.previews.new()
    for path in sorted((Path(__file__).parents[1]/'library/pictures').glob('*.png')):
        _pictures.load(path.stem, str(path), 'IMAGE')
    wm = bpy.types.WindowManager
    wm.ne_find = props.StringProperty(name='Search', description='Show everything with these words in its name', options={'SKIP_SAVE', 'TEXTEDIT_UPDATE'})
    for category, (_, name) in POPOVERS.items():
        setattr(wm, name, props.EnumProperty(name=category, items=[(g, g, '') for g in TABLE[category]], options={'SKIP_SAVE'}))
    bpy.types.VIEW3D_MT_add.append(_shift_a)


def unregister():
    bpy.types.VIEW3D_MT_add.remove(_shift_a)
    for _, name in POPOVERS.values():
        delattr(bpy.types.WindowManager, name)
    del bpy.types.WindowManager.ne_find
    bpy.utils.previews.remove(_pictures)
