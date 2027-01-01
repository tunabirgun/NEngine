# SPDX-License-Identifier: GPL-3.0-or-later
"""Compact NoeticEngine sidebar panel and operators for audio, captions, markers, formats and sequence export."""
from pathlib import Path

import bpy
from bpy import props

from .assembly import assemble_png_wav_mp4, build_sequence_scene, render_sequence_scene
from .audio import mixdown_scene_audio, place_audio_file
from .formats import RENDER_FORMATS, THEME_PALETTES, apply_render_format
from .finish_job import COMMANDS, NENGINE_OT_finish_film
from .timeline import add_title_overlay, apply_subtitles, load_subtitles, set_marker

_FORMAT_ITEMS = [
    (k, spec.label, spec.description)
    for k, spec in RENDER_FORMATS.items()
]
_THEME_ITEMS = [
    (k, pal['label'], f'{pal["label"]} caption and overlay palette')
    for k, pal in THEME_PALETTES.items()
]
_OVERLAY_ITEMS = [
    ('title', 'Title Card', 'Centered title and optional subtitle'),
    ('lower_third', 'Lower Third', 'Lower-left name and subtitle overlay'),
    ('part_card', 'Part Card', 'Interlude chapter card over dark theme ground'),
    ('dateline', 'Dateline', 'Middle-left place and date plaque'),
    ('quote', 'Quote Plate', 'Editorial quote and attribution on side margin'),
]
_CRF_ITEMS = [
    ('PERC_LOSSLESS', 'Perceptually Lossless', 'High-fidelity H.264 constant quality (recommended for masters)'),
    ('HIGH', 'High Quality', 'Compact high-quality H.264 delivery'),
    ('LOSSLESS', 'Lossless', 'Bit-exact H.264 archive (large files)'),
    ('MEDIUM', 'Medium (Draft)', 'Smaller review draft MP4'),
]


class NE_OutputSettings(bpy.types.PropertyGroup):
    format_preset: props.EnumProperty(
        name='Format',
        items=_FORMAT_ITEMS,
        default='portrait_4k',
        description='Render size, frame rate and container preset',
    )
    theme: props.EnumProperty(
        name='Palette',
        items=_THEME_ITEMS,
        default='night_study',
        description='Colour palette for captions and overlay text plates',
    )
    marker_name: props.StringProperty(
        name='Marker',
        default='Shot',
        maxlen=64,
        description='Label for a new timeline marker at the current frame',
    )
    marker_bind_camera: props.BoolProperty(
        name='Bind Active Camera',
        default=False,
        description='Bind the scene active camera to the timeline marker',
    )
    audio_path: props.StringProperty(
        name='Audio File',
        default='',
        subtype='FILE_PATH',
        description='Local WAV or audio file to place on the Video Sequencer timeline',
    )
    audio_start: props.FloatProperty(
        name='Start (s)',
        default=0.0,
        min=0.0,
        soft_max=3600.0,
        unit='TIME_ABSOLUTE',
        description='Start time in seconds from the scene start frame',
    )
    audio_gain_db: props.FloatProperty(
        name='Gain (dB)',
        default=0.0,
        min=-48.0,
        max=24.0,
        description='Level adjustment in decibels applied to the placed sound strip',
    )
    audio_pan: props.FloatProperty(
        name='Pan',
        default=0.0,
        min=-1.0,
        max=1.0,
        description='Stereo balance from left (-1) to right (+1)',
    )
    audio_mixdown_path: props.StringProperty(
        name='Mixdown WAV',
        default='',
        subtype='FILE_PATH',
        description='Output path for built-in 48 kHz stereo WAV mixdown',
    )
    subtitle_path: props.StringProperty(
        name='Subtitle File',
        default='',
        subtype='FILE_PATH',
        description='Local .srt, .vtt or .json caption file to place in the Video Sequencer',
    )
    subtitle_replace: props.BoolProperty(
        name='Replace Managed',
        default=False,
        description='Replace previously imported NoeticEngine caption strips while keeping manual strips',
    )
    overlay_kind: props.EnumProperty(
        name='Overlay',
        items=_OVERLAY_ITEMS,
        default='title',
        description='Editorial overlay layout style',
    )
    overlay_title: props.StringProperty(
        name='Heading',
        default='',
        maxlen=256,
        description='Primary title, place, or quote text',
    )
    overlay_subtitle: props.StringProperty(
        name='Subtext',
        default='',
        maxlen=256,
        description='Optional kicker, date, subtitle or attribution line',
    )
    overlay_duration: props.FloatProperty(
        name='Duration (s)',
        default=3.0,
        min=0.1,
        max=600.0,
        unit='TIME_ABSOLUTE',
        description='Length of the overlay strip in seconds',
    )
    frames_dir: props.StringProperty(
        name='PNG Folder',
        default='',
        subtype='DIR_PATH',
        description='Folder containing ordered PNG frames for sequence assembly (no rescale)',
    )
    sequence_audio_path: props.StringProperty(
        name='Master WAV',
        default='',
        subtype='FILE_PATH',
        description='Optional local original WAV aligned at frame 0 without offset',
    )
    sequence_output_path: props.StringProperty(
        name='Output MP4',
        default='',
        subtype='FILE_PATH',
        description='Destination MP4 path for H.264 high-fidelity + AAC 48 kHz stereo 320k render',
    )
    sequence_crf: props.EnumProperty(
        name='Quality',
        items=_CRF_ITEMS,
        default='PERC_LOSSLESS',
        description='H.264 constant-rate-factor fidelity setting',
    )
    film_task: props.EnumProperty(name='Task', items=COMMANDS)
    film_input: props.StringProperty(name='Picture',subtype='FILE_PATH')
    film_other: props.StringProperty(name='Compare With',subtype='FILE_PATH')
    film_loop: props.BoolProperty(name='Check Loop Join')
    film_threshold: props.IntProperty(name='Difference',min=0,max=255,default=12,
        description='Ignore differences up to this many levels. Zero compares decoded RGB exactly')
    film_destination: props.StringProperty(name='New MP4',subtype='FILE_PATH')
    sequence_overwrite: props.BoolProperty(
        name='Overwrite Existing',
        default=False,
        description='Replace an existing MP4 file at the destination path',
    )


class NENGINE_OT_output_apply_format(bpy.types.Operator):
    """Apply render resolution, 60 fps timing, export format and clean metadata flags to this scene"""
    bl_idname = 'nengine.output_apply_format'
    bl_label = 'Apply Format'
    bl_options = {'REGISTER', 'UNDO'}

    format_key: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})

    def execute(self, context):
        scene = context.scene
        key = self.format_key or scene.ne_output.format_preset
        try:
            info = apply_render_format(scene, key)
        except (ValueError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'{info["label"]}: {info["width"]}x{info["height"]} @ {info["fps"]} fps')
        return {'FINISHED'}


class NENGINE_OT_frame_diorama(bpy.types.Operator):
    """Fit a new, stationary camera to the selected set at this frame. Keeps the original camera"""
    bl_idname = 'nengine.frame_diorama'
    bl_label = 'Frame Selected Set'
    bl_options = {'REGISTER', 'UNDO'}

    margin: props.FloatProperty(name='Margin', default=.055, min=0., max=.45, subtype='FACTOR')
    black: props.BoolProperty(name='Black background', default=True)

    def execute(self, context):
        from ...scene.diorama import frame_diorama
        try:
            frame_diorama(context.selected_objects, scene=context.scene, margin=self.margin, black=self.black)
        except ValueError as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        return {'FINISHED'}


class NENGINE_OT_output_add_marker(bpy.types.Operator):
    """Add a scene or shot marker at the current timeline frame"""
    bl_idname = 'nengine.output_add_marker'
    bl_label = 'Add Shot Marker'
    bl_options = {'REGISTER', 'UNDO'}

    name: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})
    frame: props.IntProperty(default=-1, options={'HIDDEN', 'SKIP_SAVE'})

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        label = (self.name or cfg.marker_name).strip()
        target_frame = None if self.frame < 0 else self.frame
        cam = scene.camera if cfg.marker_bind_camera else None
        try:
            marker = set_marker(scene, label, frame=target_frame, camera=cam, managed=True)
        except ValueError as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Added marker "{marker.name}" at frame {marker.frame}')
        return {'FINISHED'}


class NENGINE_OT_output_add_audio(bpy.types.Operator):
    """Place a local sound file onto the Video Sequencer timeline with exact timing and gain"""
    bl_idname = 'nengine.output_add_audio'
    bl_label = 'Place Audio Strip'
    bl_options = {'REGISTER', 'UNDO'}

    filepath: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        path = self.filepath or cfg.audio_path
        if not path.strip():
            self.report({'ERROR'}, 'Choose a local audio file first')
            return {'CANCELLED'}
        try:
            strip = place_audio_file(
                scene,
                path,
                start_seconds=cfg.audio_start,
                gain_db=cfg.audio_gain_db,
                pan=cfg.audio_pan,
            )
        except (OSError, ValueError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Placed "{strip.name}" on channel {strip.channel} at frame {strip.left_handle}')
        return {'FINISHED'}


class NENGINE_OT_output_import_subtitles(bpy.types.Operator):
    """Import synchronized captions (.srt, .vtt, or .json) into caption-safe Video Sequencer text strips"""
    bl_idname = 'nengine.output_import_subtitles'
    bl_label = 'Import Subtitles'
    bl_options = {'REGISTER', 'UNDO'}

    filepath: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        path = self.filepath or cfg.subtitle_path
        if not path.strip():
            self.report({'ERROR'}, 'Choose a local .srt, .vtt, or .json subtitle file first')
            return {'CANCELLED'}
        try:
            loaded = load_subtitles(path)
            report = apply_subtitles(
                scene,
                loaded['entries'],
                theme=cfg.theme,
                replace_managed=cfg.subtitle_replace,
                skip_invalid=True,
            )
        except (OSError, ValueError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        all_errors = [*loaded['errors'], *report['errors']]
        if report['count'] == 0 and all_errors:
            self.report({'ERROR'}, all_errors[0])
            return {'CANCELLED'}
        if all_errors:
            self.report({'WARNING'}, f'Placed {report["count"]} captions ({len(all_errors)} malformed entries skipped)')
        else:
            self.report({'INFO'}, f'Placed {report["count"]} captions ({report["safe_zone"]})')
        return {'FINISHED'}


class NENGINE_OT_output_add_overlay(bpy.types.Operator):
    """Add a title, lower-third or editorial text plate at the current timeline frame"""
    bl_idname = 'nengine.output_add_overlay'
    bl_label = 'Add Text Overlay'
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        if not cfg.overlay_title.strip() and not cfg.overlay_subtitle.strip():
            self.report({'ERROR'}, 'Enter overlay heading or subtext first')
            return {'CANCELLED'}
        start_f = int(scene.frame_current)
        rate = float(scene.render.fps) / (float(scene.render.fps_base) if scene.render.fps_base else 1.0)
        end_f = start_f + max(1, int(round(cfg.overlay_duration * rate)))
        try:
            strips = add_title_overlay(
                scene,
                cfg.overlay_title,
                start_frame=start_f,
                end_frame=end_f,
                subtitle=cfg.overlay_subtitle,
                kind=cfg.overlay_kind,
                theme=cfg.theme,
            )
        except ValueError as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Added {len(strips)} overlay strip(s) at frames {start_f}..{end_f}')
        return {'FINISHED'}


class NENGINE_OT_output_build_sequence(bpy.types.Operator):
    """Build a separate 60 fps / 48 kHz sequence scene from ordered PNG frames and a local WAV"""
    bl_idname = 'nengine.output_build_sequence'
    bl_label = 'Build Sequence Scene'
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        cfg = context.scene.ne_output
        if not cfg.frames_dir.strip():
            self.report({'ERROR'}, 'Choose a folder containing ordered PNG frames first')
            return {'CANCELLED'}
        wav = cfg.sequence_audio_path.strip() or None
        try:
            built = build_sequence_scene(
                cfg.frames_dir,
                audio_path=wav,
                fps=60,
                audio_mixrate=48000,
                audio_bitrate=320,
                crf=cfg.sequence_crf,
            )
        except (OSError, ValueError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        msg = f'Created scene "{built.scene_name}" ({built.width}x{built.height}, {built.frame_count} frames @ {built.fps} fps)'
        if built.warnings:
            self.report({'WARNING'}, f'{msg}; {built.warnings[0]}')
        else:
            self.report({'INFO'}, msg)
        return {'FINISHED'}


class NENGINE_OT_output_render_sequence(bpy.types.Operator):
    """Assemble and render ordered PNG frames plus local WAV to H.264/AAC MP4 using built-in Blender"""
    bl_idname = 'nengine.output_render_sequence'
    bl_label = 'Render Sequence MP4'
    bl_options = {'REGISTER'}

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        out_path = cfg.sequence_output_path.strip()
        if not out_path:
            self.report({'ERROR'}, 'Choose an Output MP4 path first')
            return {'CANCELLED'}
        try:
            if cfg.frames_dir.strip():
                wav = cfg.sequence_audio_path.strip() or None
                res = assemble_png_wav_mp4(
                    cfg.frames_dir,
                    wav,
                    out_path,
                    keep_scene=False,
                    overwrite=cfg.sequence_overwrite,
                    fps=60,
                    audio_mixrate=48000,
                    audio_bitrate=320,
                    crf=cfg.sequence_crf,
                )
            elif scene.get('ne_sequence_scene'):
                res = render_sequence_scene(
                    scene,
                    out_path,
                    overwrite=cfg.sequence_overwrite,
                )
            else:
                self.report({'ERROR'}, 'Choose a PNG folder or switch to a built sequence scene')
                return {'CANCELLED'}
        except (OSError, ValueError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Rendered {Path(res["output"]).name} ({res["frames"]} frames, {res["bytes"]} bytes)')
        return {'FINISHED'}


class NENGINE_OT_output_mixdown_audio(bpy.types.Operator):
    """Mix down the Video Sequencer audio of this scene to a 48 kHz stereo WAV file"""
    bl_idname = 'nengine.output_mixdown_audio'
    bl_label = 'Mixdown 48 kHz WAV'
    bl_options = {'REGISTER'}

    def execute(self, context):
        scene = context.scene
        cfg = scene.ne_output
        out_path = cfg.audio_mixdown_path.strip()
        if not out_path:
            self.report({'ERROR'}, 'Choose a Mixdown WAV output path first')
            return {'CANCELLED'}
        try:
            res = mixdown_scene_audio(
                scene,
                out_path,
                overwrite=cfg.sequence_overwrite,
                mixrate=48000,
                channels='STEREO',
            )
        except (OSError, ValueError, RuntimeError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        self.report({'INFO'}, f'Mixed down {Path(res["output"]).name} ({res["bytes"]} bytes)')
        return {'FINISHED'}


def _draw_output_panel(layout, context):
    scene = context.scene
    cfg = scene.ne_output
    r = scene.render

    # 1. Format & Export (top-level summary + preset selector)
    col = layout.column(align=True)
    col.prop(cfg, 'format_preset', text='')
    col.operator('nengine.output_apply_format', icon='OUTPUT')
    rate = r.fps / (r.fps_base if r.fps_base else 1.0)
    col.label(text=f'{r.resolution_x}x{r.resolution_y} @ {rate:g} fps')

    if context.area.type == 'VIEW_3D':
        col.operator('nengine.frame_diorama', icon='CAMERA_DATA')

    # 2. Markers
    hdr, body = layout.panel('ne_out_markers', default_closed=True)
    hdr.label(text='Markers')
    if body:
        body.prop(cfg, 'marker_name', text='Name')
        body.prop(cfg, 'marker_bind_camera')
        body.operator('nengine.output_add_marker', icon='MARKER_HLT')

    # 3. Audio & Timing
    hdr, body = layout.panel('ne_out_audio', default_closed=True)
    hdr.label(text='Audio & Timing')
    if body:
        body.prop(cfg, 'audio_path', text='')
        row = body.row(align=True)
        row.prop(cfg, 'audio_start')
        row.prop(cfg, 'audio_gain_db')
        body.prop(cfg, 'audio_pan', slider=True)
        body.operator('nengine.output_add_audio', icon='SOUND')
        body.separator()
        body.prop(cfg, 'audio_mixdown_path', text='')
        body.operator('nengine.output_mixdown_audio', icon='EXPORT')

    # 4. Captions & Overlays
    hdr, body = layout.panel('ne_out_captions', default_closed=True)
    hdr.label(text='Captions & Overlays')
    if body:
        body.prop(cfg, 'theme')
        body.prop(cfg, 'subtitle_path', text='')
        body.prop(cfg, 'subtitle_replace')
        body.operator('nengine.output_import_subtitles', icon='FILE_TEXT')
        body.separator()
        body.prop(cfg, 'overlay_kind', text='')
        body.prop(cfg, 'overlay_title')
        body.prop(cfg, 'overlay_subtitle')
        body.prop(cfg, 'overlay_duration')
        body.operator('nengine.output_add_overlay', icon='FONT_DATA')

    # 5. PNG + WAV Sequence MP4
    hdr, body = layout.panel('ne_out_sequence', default_closed=True)
    hdr.label(text='Sequence MP4')
    if body:
        body.prop(cfg, 'frames_dir')
        body.prop(cfg, 'sequence_audio_path')
        body.prop(cfg, 'sequence_crf')
        body.operator('nengine.output_build_sequence', icon='SEQUENCE')
        body.prop(cfg, 'sequence_output_path')
        body.prop(cfg, 'sequence_overwrite')
        body.operator('nengine.output_render_sequence', icon='RENDER_ANIMATION')

    hdr, body = layout.panel('ne_out_finished', default_closed=True)
    hdr.label(text='Finished Film')
    if body:
        body.prop(cfg,'film_task',text='')
        body.prop(cfg,'film_input')
        if cfg.film_task=='CHECK':
            body.prop(cfg,'film_loop')
        elif cfg.film_task=='COMPARE':
            body.prop(cfg,'film_other')
            body.prop(cfg,'film_threshold')
        else:
            body.prop(cfg,'sequence_audio_path')
            body.prop(cfg,'film_destination')
        label = next(title for key,title,_ in COMMANDS if key==cfg.film_task)
        body.operator('nengine.finish_film',text=label)
        report = context.scene.get('ne_last_film_'+cfg.film_task)
        if isinstance(report,str) and report in bpy.data.texts:
            body.label(text='Last report in Text Editor')
            body.label(text=report,icon='TEXT')


class NENGINE_PT_output(bpy.types.Panel):
    bl_idname = 'NENGINE_PT_output'
    bl_label = 'Audio, Captions & Output'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'NoeticEngine'
    bl_options = {'DEFAULT_CLOSED'}

    @classmethod
    def poll(cls, context):
        return context.scene is not None

    def draw(self, context):
        _draw_output_panel(self.layout, context)


class NENGINE_PT_output_vse(bpy.types.Panel):
    bl_idname = 'NENGINE_PT_output_vse'
    bl_label = 'Audio, Captions & Output'
    bl_space_type = 'SEQUENCE_EDITOR'
    bl_region_type = 'UI'
    bl_category = 'NoeticEngine'

    @classmethod
    def poll(cls, context):
        return context.scene is not None

    def draw(self, context):
        _draw_output_panel(self.layout, context)


CLASSES = (
    NE_OutputSettings,
    NENGINE_OT_output_apply_format,
    NENGINE_OT_frame_diorama,
    NENGINE_OT_output_add_marker,
    NENGINE_OT_output_add_audio,
    NENGINE_OT_output_import_subtitles,
    NENGINE_OT_output_add_overlay,
    NENGINE_OT_output_build_sequence,
    NENGINE_OT_output_render_sequence,
    NENGINE_OT_output_mixdown_audio,
    NENGINE_OT_finish_film,
    NENGINE_PT_output,
    NENGINE_PT_output_vse,
)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.ne_output = props.PointerProperty(type=NE_OutputSettings)


def unregister():
    if hasattr(bpy.types.Scene, 'ne_output'):
        del bpy.types.Scene.ne_output
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
