# SPDX-License-Identifier: GPL-3.0-or-later
"""Browse local motion clips and built-in activities without scanning during draw."""
from pathlib import Path

import bpy
from bpy import props

from .character import NENGINE_OT_gnm_body
from ..solver.movements import MOVEMENTS

_PAGE_SIZE = 20
_results = []
_search = None
_error = ''


class NE_MotionExcerpt(bpy.types.PropertyGroup):
    key: props.StringProperty()
    start: props.FloatProperty(name='Start', min=0)
    seconds: props.FloatProperty(name='Length', min=.1, max=120)


class NE_MotionLibrarySettings(bpy.types.PropertyGroup):
    folder: props.StringProperty(name='Library folder', subtype='DIR_PATH', options={'PATH_SUPPORTS_BLEND_RELATIVE'})
    query: props.StringProperty(name='Search')
    category: props.StringProperty(name='Category')
    movement: props.EnumProperty(name='Movement', items=[('ALL', 'All movements', '')] +
                                 [(name, name, '') for name in MOVEMENTS])
    page: props.IntProperty(name='Page', default=1, min=1)
    start: props.FloatProperty(name='Start (s)', default=0, min=0)
    seconds: props.FloatProperty(name='Duration (s)', default=5, min=0.1, max=120)
    paired: props.BoolProperty(name='Include partner', default=True)
    flat_floor: NENGINE_OT_gnm_body.__annotations__['flat_floor']
    free_wrists: NENGINE_OT_gnm_body.__annotations__['free_wrists']
    stabilize_feet: props.BoolProperty(name='Steady planted feet', default=True,
        description='Reduce small slides during sustained floor contact in recordings')
    pick: props.IntProperty(default=-1, options={'SKIP_SAVE'})
    looks: props.BoolProperty(name='Body and wardrobe')
    clips: props.CollectionProperty(type=NE_MotionExcerpt)
    blend: props.FloatProperty(name='Blend (s)', default=.45, min=.1, max=2)
    hair: NENGINE_OT_gnm_body.__annotations__['hair']
    hair_color: NENGINE_OT_gnm_body.__annotations__['hair_color']
    eyewear: NENGINE_OT_gnm_body.__annotations__['eyewear']
    bag: NENGINE_OT_gnm_body.__annotations__['bag']
    cloth: NENGINE_OT_gnm_body.__annotations__['cloth']
    face: NENGINE_OT_gnm_body.__annotations__['face']
    glasses: NENGINE_OT_gnm_body.__annotations__['glasses']
    hat: NENGINE_OT_gnm_body.__annotations__['hat']
    outfit: NENGINE_OT_gnm_body.__annotations__['outfit']
    shoes: NENGINE_OT_gnm_body.__annotations__['shoes']
    height: NENGINE_OT_gnm_body.__annotations__['height']
    chest: NENGINE_OT_gnm_body.__annotations__['chest']
    waist: NENGINE_OT_gnm_body.__annotations__['waist']
    hips: NENGINE_OT_gnm_body.__annotations__['hips']
    reach: NENGINE_OT_gnm_body.__annotations__['reach']


def _criteria(settings):
    return (bpy.path.abspath(settings.folder), settings.query, settings.category,
            '' if settings.movement == 'ALL' else settings.movement)


def _appearance(settings):
    look = {name: getattr(settings, name) for name in
            ('hair', 'hair_color', 'face', 'eyewear', 'hat', 'outfit', 'shoes', 'bag', 'cloth',
             'height', 'chest', 'waist', 'hips', 'reach')}
    # Blender stores distance controls as floats. Restore both inclusive height limits.
    look['height'] = round(look['height'], 6)
    eyewear = look.pop('eyewear')
    look['glasses'] = eyewear if eyewear != 'none' else settings.glasses
    for key in ('face', 'hat'):
        if look[key] == 'none':
            look[key] = None
    return look


class NENGINE_OT_stair_walk(bpy.types.Operator):
    """Create the stair mesh and a dressed character walking on its treads"""
    bl_idname = 'nengine.stair_walk'
    bl_label = 'Add Stair Walk'
    bl_options = {'UNDO', 'REGISTER'}

    steps: props.IntProperty(name='Steps', default=5, min=2, max=16)
    descending: props.BoolProperty(name='Descend', default=False)
    rise: props.FloatProperty(name='Rise', default=.16, min=.10, max=.19, subtype='DISTANCE')
    tread: props.FloatProperty(name='Tread', default=.30, min=.27, max=.40, subtype='DISTANCE')

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        from ..scene.motion_library import add_stair_walk
        settings = context.scene.ne_motion_library
        try:
            add_stair_walk(settings.folder, steps=self.steps, descending=self.descending,
                           rise=round(self.rise, 5), tread=round(self.tread, 5), **_appearance(settings))
            return {'FINISHED'}
        except (ValueError, OSError, RuntimeError, KeyError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}


class NENGINE_OT_index_motions(bpy.types.Operator):
    """Create motions.json from local CMU and HOLD recordings, preserving any existing index"""
    bl_idname = 'nengine.index_motions'
    bl_label = 'Create Library Index'

    @classmethod
    def poll(cls, context):
        return bool(context.scene.ne_motion_library.folder)

    def execute(self, context):
        from ..motion_index import index
        settings = context.scene.ne_motion_library
        try:
            count, pairs = index(Path(bpy.path.abspath(settings.folder)))
        except (ValueError, OSError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Recordings indexed {count} · Paired takes {pairs}')
        return bpy.ops.nengine.search_motions()


class NENGINE_OT_search_motions(bpy.types.Operator):
    bl_idname = 'nengine.search_motions'
    bl_label = 'Search Library'

    def execute(self, context):
        global _results, _search, _error
        from ..scene.motion_library import search_motions
        settings = context.scene.ne_motion_library
        try:
            found = search_motions(*_criteria(settings))
            _results = list(found)
            _search = _criteria(settings)
            _error = ''
            settings.page = 1
            settings.pick = -1
            return {'FINISHED'}
        except (OSError, ValueError, KeyError) as exc:
            _results, _search, _error = [], None, str(exc)
            self.report({'ERROR'}, _error)
            return {'CANCELLED'}


class NENGINE_OT_pick_motion(bpy.types.Operator):
    """Highlight a random search result without adding it to the scene"""
    bl_idname = 'nengine.pick_motion'
    bl_label = 'Pick at Random'

    def execute(self, context):
        from random import SystemRandom
        settings = context.scene.ne_motion_library
        if not _results or _search != _criteria(settings):
            return {'CANCELLED'}
        settings.pick = SystemRandom().randrange(len(_results))
        settings.page = settings.pick // _PAGE_SIZE + 1
        return {'FINISHED'}


class NENGINE_OT_queue_motion(bpy.types.Operator):
    """Queue a single performer at the selected start time and duration"""
    bl_idname = 'nengine.queue_motion'
    bl_label = 'Queue Clip'
    bl_options = {'UNDO'}
    key: props.StringProperty()
    remove: props.IntProperty(default=-1)

    def execute(self, context):
        settings = context.scene.ne_motion_library
        if 0 <= self.remove < len(settings.clips):
            settings.clips.remove(self.remove)
        elif _search == _criteria(settings) and any(
                row['id'] == self.key and row['source'] != 'NEngine' for row in _results):
            item = settings.clips.add()
            item.key, item.start, item.seconds = self.key, settings.start, settings.seconds
        else:
            return {'CANCELLED'}
        return {'FINISHED'}


class NENGINE_OT_sequence(bpy.types.Operator):
    """Blend the queued excerpts in order onto a new single-person rig"""
    bl_idname = 'nengine.motion_sequence'
    bl_label = 'Bake Sequence'
    bl_options = {'UNDO'}

    def execute(self, context):
        from ..scene.motion_library import add_motion_sequence
        settings = context.scene.ne_motion_library
        try:
            entries = [(c.key, c.start, c.seconds) for c in settings.clips]
            add_motion_sequence(settings.folder, entries, blend=settings.blend, flat_floor=settings.flat_floor,
                                stabilize_feet=settings.stabilize_feet, **_appearance(settings))
            return {'FINISHED'}
        except (ValueError, OSError, RuntimeError, KeyError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}


class NENGINE_OT_add_library_motion(bpy.types.Operator):
    bl_idname = 'nengine.add_library_motion'
    bl_label = 'Add Motion'
    bl_options = {'UNDO'}
    key: props.StringProperty()
    source: props.StringProperty()
    detail: props.StringProperty()

    @classmethod
    def description(cls, context, properties):
        return properties.detail

    def execute(self, context):
        settings = context.scene.ne_motion_library
        if _search != _criteria(settings) or not any(
                row['id'] == self.key and row['source'] == self.source for row in _results):
            self.report({'ERROR'}, 'Search the library again')
            return {'CANCELLED'}
        try:
            if self.source == 'NEngine':
                return bpy.ops.nengine.activity('INVOKE_DEFAULT', action=self.key.split(':', 1)[1])
            from ..scene.motion_library import add_motion
            appearance = _appearance(settings)
            add_motion(bpy.path.abspath(settings.folder), self.key, start=settings.start,
                       seconds=settings.seconds, paired=settings.paired, flat_floor=settings.flat_floor,
                       free_wrists=settings.free_wrists,
                       stabilize_feet=settings.stabilize_feet, **appearance)
            return {'FINISHED'}
        except (OSError, ValueError, KeyError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}


class NENGINE_OT_check_outfit(bpy.types.Operator):
    """Check visible layers and the top against the full skin at the current frame"""
    bl_idname = 'nengine.check_outfit'
    bl_label = 'Check Outfit at Current Frame'

    @classmethod
    def poll(cls, context):
        return bool(context.object and (context.object.get('ne_layer') or
                    (context.object.type == 'ARMATURE' and 'spine_3' in context.object.pose.bones)))

    def execute(self, context):
        from ..scene.wardrobe import check_fit, check_outfit
        obj = context.object
        rig = obj if obj.type == 'ARMATURE' else obj.parent
        frame = context.scene.frame_current + context.scene.frame_subframe
        hits = check_outfit(rig, [frame])
        if hits:
            for _, a, b, _ in hits:
                self.report({'WARNING'}, f'Surface intersection between {a} and {b}')
        top = next((o for o in rig.children if o.get('ne_layer') == 'top'), None)
        if top and top.modifiers.get('Skin clearance'):
            try:
                fit, = check_fit(rig, [frame])
            except ValueError as exc:
                self.report({'WARNING'}, str(exc))
                return {'CANCELLED'}
            warning = hits or any(fit[k] for k in ('skin_pairs', 'inside', 'garment_self', 'underarm_self'))
            self.report({'WARNING' if warning else 'INFO'},
                        f"Top to skin {fit['clearance']*1000:.1f} mm · Crossings {fit['skin_pairs']} · "
                        f"Inside vertices {fit['inside']} · Top folds {fit['garment_self']} · "
                        f"Underarm folds {fit['underarm_self']}")
        elif not hits:
            self.report({'INFO'}, 'No intersections in the tested outfit pairs at this frame')
        return {'FINISHED'}


class NENGINE_PT_motion_library(bpy.types.Panel):
    bl_label = 'Motion Library'
    bl_category = 'NoeticEngine'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_options = {'DEFAULT_CLOSED'}

    def draw(self, context):
        layout = self.layout
        settings = context.scene.ne_motion_library
        layout.prop(settings, 'folder')
        if settings.folder:
            layout.operator('nengine.index_motions', icon='FILE_NEW')
        box = layout.box()
        box.prop(settings, 'looks', icon='TRIA_DOWN' if settings.looks else 'TRIA_RIGHT', emboss=False)
        if settings.looks:
            for name in ('height', 'chest', 'waist', 'hips', 'reach', 'hair', 'hair_color', 'face',
                         'eyewear', 'hat', 'outfit', 'shoes', 'bag', 'cloth'):
                box.prop(settings, name)
            box.operator('nengine.check_outfit')
        layout.prop(settings, 'movement')
        if settings.folder and settings.movement in {'ALL', 'Walking', 'Climbing'}:
            layout.operator('nengine.stair_walk', icon='ADD')
        layout.prop(settings, 'query')
        layout.prop(settings, 'category')
        layout.operator('nengine.search_motions', icon='VIEWZOOM')
        if settings.clips:
            queue = layout.box()
            queue.label(text='Sequence · One person')
            for i, clip in enumerate(settings.clips):
                row = queue.row(align=True)
                row.label(text=clip.key)
                row.operator('nengine.queue_motion', text='', icon='X').remove = i
                row = queue.row(align=True)
                row.prop(clip, 'start')
                row.prop(clip, 'seconds')
            queue.prop(settings, 'blend')
            if len(settings.clips) > 1:
                queue.operator('nengine.motion_sequence')
        if _search != _criteria(settings):
            layout.label(text=_error or 'Search to refresh results')
            return
        pages = max(1, (len(_results) + _PAGE_SIZE - 1) // _PAGE_SIZE)
        page = min(settings.page, pages)
        layout.label(text=f'{len(_results)} results · {page} / {pages}')
        if not _results:
            return
        controls = layout.row(align=True)
        controls.prop(settings, 'page')
        controls.operator('nengine.pick_motion')
        layout.label(text='CMU and HOLD include body motion only')
        first = (page-1)*_PAGE_SIZE
        for index, item in enumerate(_results[first:page*_PAGE_SIZE], first):
            row = layout.row(align=True)
            button = row.operator('nengine.add_library_motion', text=item['title'], icon='ADD',
                                  depress=index == settings.pick)
            button.key, button.source = item['id'], item['source']
            duration = item.get('seconds')
            partner = item.get('partner')
            detail = f"{item['title']} | {item['id']} | {item['source']}"
            if duration is not None:
                detail += f' | {duration:g} s'
            if partner:
                detail += f' | Partner: {partner}'
            button.detail = detail
            info = item['source']
            if duration is not None:
                info += f' · {duration:g}s'
            if partner:
                info += ' · Pair'
            row.label(text=info)
            if item['source'] != 'NEngine':
                row.operator('nengine.queue_motion', text='Queue').key = item['id']
        box = layout.box()
        box.prop(settings, 'start')
        box.prop(settings, 'seconds')
        box.prop(settings, 'paired')
        box.prop(settings, 'free_wrists', text='CMU · Clear hips and thighs')
        box.prop(settings, 'flat_floor')
        row = box.row()
        row.enabled = settings.flat_floor
        row.prop(settings, 'stabilize_feet')


CLASSES = (NE_MotionExcerpt, NE_MotionLibrarySettings, NENGINE_OT_queue_motion, NENGINE_OT_sequence,
           NENGINE_OT_stair_walk, NENGINE_OT_index_motions, NENGINE_OT_search_motions, NENGINE_OT_pick_motion,
           NENGINE_OT_add_library_motion, NENGINE_OT_check_outfit, NENGINE_PT_motion_library)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.ne_motion_library = props.PointerProperty(type=NE_MotionLibrarySettings)


def unregister():
    global _results, _search, _error
    del bpy.types.Scene.ne_motion_library
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    _results, _search, _error = [], None, ''
