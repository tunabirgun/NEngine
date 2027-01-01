# SPDX-License-Identifier: GPL-3.0-or-later
"""The sidebar. From top to bottom: add something, move a person, change what is selected, the look of the scene."""
from math import pi

import bpy
from bpy import props
from mathutils import Vector

from ..options import LABELS, MATERIAL_CATALOG, OBJECTS, OPTION_TABLES, preset
from ..options.animation import connect
from ..options.builder import rebuild_now
from ..options.catalogs import describe
from ..options.models import bookcase, new_case
from ..options.movements import MOVEMENTS
from ..options.sequence import read as steps_of
from ..scene import build
from ..scene import templates
from ..scene.look import own_readers
from ..scene.materials import relevant_fields
from . import add, character, movement, presets, settings, surface, verification, work
from .settings import SCENE, apply, base, equal, follows, read, select, selected, selected_material
from .surface import material_name


class NENGINE_OT_new_stage(bpy.types.Operator):
    """Create a separate scene with a camera, lighting and an editable looping action"""
    bl_idname = 'nengine.new_stage'
    bl_label = 'New NoeticEngine Scene'
    bl_options = {'REGISTER','UNDO'}

    template: props.EnumProperty(
        name='Scene', default='isometric-room',
        items=[(key,row[0],f'Create a new scene using {row[0]}') for key,row in templates.TEMPLATES.items()])
    scene_title: props.StringProperty(name='Name')
    aspect: props.EnumProperty(name='Frame', default='LANDSCAPE',items=[
        ('LANDSCAPE','Landscape 16:9','1920 × 1080'), ('PORTRAIT','Portrait 9:16','1080 × 1920'),
        ('SQUARE','Square','1080 × 1080'), ('UHD','Landscape 4K','3840 × 2160'),
        ('UHD_VERTICAL','Portrait 4K','2160 × 3840')])
    seconds: props.FloatProperty(name='Seconds',default=4,min=.25,max=60)
    fps: props.IntProperty(name='Frames per Second',default=60,min=1,max=120)
    step: props.IntProperty(name='Key Every',description='Frames between baked poses. Blender interpolates the frames in between',
                            default=4,min=1,max=12)

    @classmethod
    def poll(cls,context):
        return context.mode=='OBJECT' and context.window is not None and work.running is None

    def invoke(self,context,event):
        return context.window_manager.invoke_props_dialog(self,width=360)

    def execute(self,context):
        width,height={'LANDSCAPE':(1920,1080),'PORTRAIT':(1080,1920),'SQUARE':(1080,1080),
                      'UHD':(3840,2160),'UHD_VERTICAL':(2160,3840)}[self.aspect]
        context.window.cursor_set('WAIT')
        try:
            scene = templates.new_scene(self.template, name=self.scene_title.strip() or None,
                                        seconds=self.seconds, fps=self.fps, width=width, height=height,
                                        step=self.step, context=context)
        except (ValueError,RuntimeError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        finally:
            context.window.cursor_set('DEFAULT')
        for area in context.screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.region_3d.view_perspective='CAMERA'
        self.report({'INFO'},f'Created {scene.name}')
        return {'FINISHED'}


class NENGINE_OT_walk(bpy.types.Operator):
    """Make a new scene with a furnished room and a person who walks through it"""
    bl_idname = "nengine.walk"
    bl_label = "Walk Through Room"
    bl_options = {'REGISTER', 'UNDO'}

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and context.window is not None and work.running is None

    def execute(self, context):
        scene = build(context)
        rig = next(o for o in scene.objects if o.type == 'ARMATURE')
        start, finish = sorted((o for o in scene.objects if o.type == 'EMPTY'), key=lambda o: -o.location.y)
        connect(rig, rig.children[0], start, finish)
        rig['ne_status'] = scene['walk_check']
        rig['ne_range'] = scene.frame_end
        case = new_case(rig.users_collection[0], (1.67, -2.5, 0))
        case.rotation_euler.z = -pi/2
        apply(context, case, 'bookcase', preset('bookcase', 'Library'))
        for item in scene.objects:
            if item.name.startswith('Side wall') and item.location.y < -5:
                item.hide_viewport = item.hide_render = True
        cam = scene.camera
        cam.location = (-9, -10, 8)
        cam.rotation_euler = (Vector((0, -2.5, 1.15))-cam.location).to_track_quat('-Z', 'Y').to_euler()
        cam.data.ortho_scale = 9.2
        settings.note(rig, 'person')
        settings.note(rig, 'walk')
        for kind in SCENE:
            apply(context, scene, kind, preset(kind))
        select(context, rig)
        return {'FINISHED'}


class NENGINE_OT_rebuild(bpy.types.Operator):
    """Build the shape again from the settings. A mesh edited by hand stays in the file"""
    bl_idname = 'nengine.rebuild'
    bl_label = 'Rebuild Shape'
    bl_options = {'UNDO'}

    @classmethod
    def poll(cls, context):
        obj = selected(context)
        return context.mode == 'OBJECT' and bool(obj and obj.is_editable and obj['ne_kind'] != 'person')

    def execute(self, context):
        obj = selected(context)
        kind = obj['ne_kind']
        shown = True
        if kind in OBJECTS:
            shown = rebuild_now(obj, kind, replace=True)
        else:
            bookcase(obj, replace=True)
        settings.note(obj, kind)
        settings.refuse(obj, kind, None if shown else settings.OWN_MATERIAL)
        settings.follow_look(context.scene, obj)
        return {'FINISHED'}


NEEDS = {n for m in MOVEMENTS.values() for n in m.needs}


def copy_parts(parts):
    """Independent copies of these objects with their data and motion, pointing at each other as the originals do."""
    copies = {o: o.copy() for o in parts}
    for old, new in copies.items():
        if old.data and old.type != 'EMPTY':
            new.data = old.data.copy()
        if old.parent in copies:
            new.parent = copies[old.parent]
        limits = [c for bone in new.pose.bones for c in bone.constraints] if new.pose else []
        for holder in (new, *new.modifiers, *new.constraints, *limits):
            for p in holder.bl_rna.properties:
                if p.type == 'POINTER' and not p.is_readonly and p.identifier != 'parent':
                    target = getattr(holder, p.identifier)
                    if isinstance(target, bpy.types.Object) and target in copies:
                        setattr(holder, p.identifier, copies[target])
        for holder in (new, new.data, getattr(new.data, 'shape_keys', None)):
            anim = getattr(holder, 'animation_data', None)
            for user in (anim, *(s for t in anim.nla_tracks for s in t.strips)) if anim else ():
                if user.action:
                    user.action = user.action.copy()
                    for name in NEEDS:
                        if user.action.get(name) in copies:
                            user.action[name] = copies[user.action[name]]
    return copies


class NENGINE_OT_asset(bpy.types.Operator):
    """Keep an independent copy in the current file's Asset Browser"""
    bl_idname = 'nengine.asset'
    bl_label = 'Save as Asset'
    bl_options = {'UNDO'}

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and selected(context) is not None

    def execute(self, context):
        obj = selected(context)
        kind = obj['ne_kind']
        if kind == 'person':
            asset = bpy.data.collections.new('Person and Walk')
            here = set(context.scene.objects)
            copies = copy_parts(dict.fromkeys(o for o in (obj, *obj.children_recursive, obj.ne_start, obj.ne_finish, *(
                s.needs.get(n) for s in steps_of(obj)[0] for n in ('ne_start', 'ne_finish', 'ne_path'))) if o in here))
            for copy in copies.values():
                asset.objects.link(copy)
            copies[obj].pop('ne_range', None)
            asset.instance_offset = copies[obj].location
        else:
            asset = copy_parts([obj])[obj]
            asset.location = (0, 0, 0)
        asset.asset_mark()
        if kind in OBJECTS:
            spec = OBJECTS[kind]
            describe(asset.asset_data, spec.home, spec.label, spec.route)
        else:
            describe(asset.asset_data, 'Saved versions', kind.title(), 'Editable ' + kind)
        asset.asset_generate_preview()
        self.report({'INFO'}, 'Saved in Current File')
        return {'FINISHED'}


class NENGINE_OT_restore(bpy.types.Operator):
    """Bring back the design of NoeticEngine: black outlines, muted colours, calm light and natural pace"""
    bl_idname = 'nengine.restore'
    bl_label = 'Restore NoeticEngine Design'
    bl_options = {'REGISTER', 'UNDO'}

    look: props.BoolProperty(name='Outlines and Look', default=True, description='Outlines, shadows and surfaces of the scene')
    light: props.BoolProperty(name='Light', default=True, description='Calm light, if the scene uses a light of NoeticEngine. Your own lamps stay as they are')
    colours: props.BoolProperty(name='Colours', default=True, description='Give people, objects and materials the colours of their presets')
    pace: props.BoolProperty(name='Pace', default=True, description='Give every movement the speed and time of its preset')

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and work.running is None

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self, confirm_text='Restore')

    def execute(self, context):
        scene, kept = context.scene, []
        if self.look:
            apply(context, scene, 'look', preset('look'), 'Better')
        if self.light and follows(scene, 'light'):
            apply(context, scene, 'light', preset('light'), 'Calm')

        def back(obj, kind, units):
            chosen, values = base(obj, kind)[1], read(obj, kind)
            wanted = {**values, **{f.name: chosen[f.name] for f in OPTION_TABLES[kind] if units(f)}}
            if wanted != values:
                try:
                    apply(context, obj, kind, wanted)
                except ValueError:
                    kept.append(obj.name)

        for obj in [o for o in scene.objects if o.get('ne_kind') in LABELS and o.is_editable]:
            if self.colours:
                back(obj, obj['ne_kind'], lambda f: f.unit == 'rgb')
            if self.pace and obj['ne_kind'] == 'person':
                chosen = obj.ne_step
                for k in range(len(steps_of(obj)[0])):
                    obj.ne_step = k
                    back(obj, settings.movement(obj)[0], lambda f: f.unit in ('m/s', 's'))
                obj.ne_step = chosen
        if self.colours:
            for mat in {s.material for o in scene.objects for s in o.material_slots if s.material}:
                if mat.get('ne_material') and mat.is_editable:
                    back(mat, 'material', lambda f: f.name == 'tone')
        if kept:
            self.report({'WARNING'}, f'Edited by hand and left as they are: {", ".join(kept)}')
        return {'FINISHED'}


def field_row(layout, context, group, kind, f, chosen):
    """One setting. If it differs from the preset, a small button takes it back."""
    split = not work.narrow(context) and kind != 'look'  # its names are long, and nearly all are switches
    above = not split and (f.unit in ('choice', 'rgb') or f.unit != 'bool' and len(f.label) > 12)  # others show their name in the field
    if above:
        layout.label(text=f.label)
    row = layout.row(align=True)
    row.use_property_decorate = False
    row.use_property_split = split
    row.prop(group, f.name, slider=f.unit == '%', text='' if above else None)
    value = getattr(group, f.name)
    if equal(tuple(value) if f.unit == 'rgb' else value, chosen[f.name]):
        if split or f.unit != 'bool':
            row.label(text='', icon='BLANK1')
    else:
        op = row.operator('nengine.reset', text='', icon='LOOP_BACK', emboss=False)
        op.kind, op.field = kind, f.name


def draw_settings(layout, context, obj, kind):
    """Preset, what is needed, main settings, closed groups: the same order for everything."""
    group = settings.settings(obj, kind)
    layout.enabled = obj.is_editable and context.mode == 'OBJECT' and work.running is None
    if kind in SCENE and not follows(obj, kind):
        if kind == 'look':
            layout.operator('nengine.choose', text='Use NoeticEngine Look', icon='SHADING_RENDERED').kind = kind
        else:
            layout.popover('NENGINE_PT_choose_light', text='Choose a Light', icon='LIGHT_SUN')
        return
    query = context.window_manager.ne_search.strip()
    allowed = set(relevant_fields(obj['ne_material'])) if kind == 'material' else None
    table = [f for f in OPTION_TABLES[kind] if allowed is None or f.name in allowed]
    fields = [f for f in table if f.level > 1 and f.matches(query)]  # level 1 is chosen by picture
    name, chosen = base(obj, kind)
    values = read(obj, kind)
    changed = [f for f in table if not equal(values[f.name], chosen[f.name])]
    row = layout.row(align=True)
    row.context_string_set('ne_kind', kind)
    title = '* '*bool(changed) + name.partition(' (')[0]
    if kind == 'light':
        row.popover('NENGINE_PT_choose_light', text=title, icon_value=add.picture('light '+obj.ne_light.light))
    else:
        row.menu('NENGINE_MT_presets', text=title, icon='NONE' if work.narrow(context) else 'PRESET')
    if changed:
        row.operator('nengine.reset', text='', icon='LOOP_BACK').kind = kind
    refused = obj.get('ne_refused', {}).get(kind)
    if refused:
        work.tell(layout, context, refused, 'ERROR')
        if kind not in ('person', 'material', *SCENE, *MOVEMENTS):
            layout.operator('nengine.rebuild', icon='FILE_REFRESH')
    if kind in MOVEMENTS:
        movement.draw_needs(layout, context, obj, kind)
    details = {}
    for f in fields:
        parent = layout
        if f.level == 3 and not query:
            if f.group not in details:
                header, details[f.group] = layout.panel('ne_' + kind + f.group, default_closed=True)
                header.label(text=f'* {f.group}' if any(c.group == f.group for c in changed) else f.group)
            parent = details[f.group]
        if parent:
            field_row(parent, context, group, kind, f, chosen)


class Sidebar:
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'NoeticEngine'


class NENGINE_PT_walk(Sidebar, bpy.types.Panel):
    bl_idname = "NENGINE_PT_walk"
    bl_label = "Add"

    def draw(self, context):
        layout, wm = self.layout, context.window_manager
        layout.prop(wm, 'ne_search', text='', icon='VIEWZOOM', placeholder='Search')
        query = wm.ne_search.strip()
        if not query:
            add.draw_add(layout, context)
            return
        objects = add.found(query)
        column = layout.column(align=True)
        for kind, label in objects[:8]:
            column.operator('nengine.add', text=label, icon_value=add.picture(kind)).kind = kind
        if len(objects) > 8:
            column.label(text=f'{len(objects)-8} more objects. Type another word')
        shown = bool(objects)
        for kind in MOVEMENTS:
            shown |= movement.draw_choices(column, kind, query=query)
        from .activities import matches
        for key, title in matches(query):
            shown = True
            column.operator('nengine.activity', text=title, icon='ACTION').action = key
        if not shown:
            layout.label(text='No object or movement of that name')
        layout.label(text='Settings are filtered below')


class NENGINE_PT_movement(Sidebar, bpy.types.Panel):
    bl_label = 'Movement'

    def draw(self, context):
        movement.draw_movement(self.layout, context)


class NENGINE_PT_edit_movement(Sidebar, bpy.types.Panel):
    bl_label = ''

    @classmethod
    def poll(cls, context):
        found = movement.people(context)
        return bool(found) and settings.movement(found[0])[1] is not None

    def draw_header(self, context):
        self.layout.label(text=LABELS[settings.movement(movement.people(context)[0])[0]])

    def draw(self, context):
        rig = movement.people(context)[0]
        draw_settings(self.layout, context, rig, settings.movement(rig)[0])


class NENGINE_PT_bake(Sidebar, bpy.types.Panel):
    bl_label = 'Bake & Edit'
    poll = NENGINE_PT_edit_movement.poll

    def draw(self, context):
        movement.draw_bake(self.layout, context, movement.people(context)[0])


class NENGINE_PT_edit_object(Sidebar, bpy.types.Panel):
    """The chosen object or person"""
    bl_label = ''

    @classmethod
    def poll(cls, context):
        obj = selected(context)
        return obj is not None and not obj.get('ne_retarget')

    def draw_header(self, context):
        self.layout.label(text=LABELS[selected(context)['ne_kind']])

    def draw(self, context):
        obj = selected(context)
        draw_settings(self.layout, context, obj, obj['ne_kind'])
        if own := surface.own_choices(obj):
            work.tell(self.layout, context, f"Your own material: {', '.join(own)}")
        self.layout.operator('nengine.asset', icon='ASSET_MANAGER')


class NENGINE_UL_materials(bpy.types.UIList):
    """The materials of the selected object"""
    def draw_item(self, context, layout, obj, slot, icon, active_data, active_property, index):
        names = [material_name(s.material) if s.material else '' for s in obj.material_slots[:index+1]]
        again = names.count(names[-1])
        layout.label(text=f'{names[-1]} {again}' if again > 1 else names[-1], icon_value=icon)


class NENGINE_PT_edit_material(Sidebar, bpy.types.Panel):
    bl_label = 'Material'

    @classmethod
    def poll(cls, context):
        return bool(surface.meshes(context))

    def draw(self, context):
        layout, obj, ours = self.layout, context.active_object, selected_material(context)
        if len(obj.material_slots) > 1:
            layout.template_list('NENGINE_UL_materials', '', obj, 'material_slots', obj, 'active_material_index', rows=2)
        mat = obj.active_material
        name = MATERIAL_CATALOG[ours['ne_material']].label if ours else material_name(mat) if mat else 'Choose a Material'
        icon = add.picture('material '+ours['ne_material']) if ours else layout.icon(mat) if mat else 0
        layout.popover('NENGINE_PT_choose_material', text=name, icon_value=icon)
        if ours:
            draw_settings(layout, context, ours, 'material')


class NENGINE_PT_edit_light(Sidebar, bpy.types.Panel):
    bl_label = 'Light'

    def draw(self, context):
        draw_settings(self.layout, context, context.scene, 'light')
        if follows(context.scene, 'light'):
            from ..scene.lighting import light_preset_note
            if note := light_preset_note(context.scene):
                work.tell(self.layout, context, note)
            self.layout.operator('nengine.own_light')


class NENGINE_PT_edit_look(Sidebar, bpy.types.Panel):
    bl_label = 'Look of the Scene'
    bl_options = {'DEFAULT_CLOSED'}

    @classmethod
    def poll(cls, context):
        return context.scene is not None

    def draw(self, context):
        draw_settings(self.layout, context, context.scene, 'look')
        self.layout.operator('nengine.restore', icon='LOOP_BACK')


PANELS = NENGINE_PT_walk, NENGINE_PT_movement, NENGINE_PT_edit_movement, NENGINE_PT_bake, NENGINE_PT_edit_object, NENGINE_PT_edit_material, NENGINE_PT_edit_light, NENGINE_PT_edit_look
register_ui, unregister_ui = bpy.utils.register_classes_factory((
    *presets.CLASSES, *movement.CLASSES, *add.CLASSES, *surface.CLASSES, work.NENGINE_OT_cancel, NENGINE_OT_walk, NENGINE_OT_new_stage, NENGINE_OT_rebuild, NENGINE_OT_asset,
    NENGINE_OT_restore, NENGINE_UL_materials, *character.CLASSES, *PANELS))
HANDLERS = ((bpy.app.handlers.load_post, own_readers), (bpy.app.handlers.render_init, own_readers), (bpy.app.handlers.load_pre, work.forget))


def register():
    settings.register()
    register_ui()
    add.register()
    surface.register()
    verification.register()
    for handlers, function in HANDLERS:
        handlers.append(function)


def unregister():
    work.forget()
    for handlers, function in HANDLERS:
        handlers.remove(function)
    verification.unregister()
    surface.unregister()
    add.unregister()
    unregister_ui()
    settings.unregister()
