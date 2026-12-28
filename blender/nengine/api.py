# SPDX-License-Identifier: GPL-3.0-or-later
"""Public Python interface for NEngine in Blender's Text Editor and Console.

Use the native helpers here for Blender objects and actions. The engine namespaces
expose the procedural factories and planners, with source coordinates in metres
and Y up. bake_take converts an entire group into Blender's Z-up coordinates.
"""
import bpy

from . import capture, options
from .checks.staging import check_staging
from .checks.motion import ClearanceRule, FootConfig, IntentionalContact, SupportContactSpec, check_motion
from .engine import index as engine
from .engine.core import three
from .engine.js import Obj, undefined
from .engine.runtime.routing_opt import load_catalogs
from .options.builder import _to_js_obj
from .scene.acting import acting_take
from .scene.street_actor import StreetActor, street_actor
from .scene.diorama import check_fixed_camera, frame_diorama
from .scene.spatial_audio import footfall_cues, mix_camera_audio, sample_camera_audio
from .scene.winter_wear import attach_winter_wear
from .scene.activities import GROUPS, TITLES, activity
from .scene.gnm import bake_gnm_body
from .scene.wardrobe import check_fit, check_outfit
from .scene.motion_library import add_motion, add_motion_sequence, add_stair_walk, search_motions
from .scene.garment import bind_garment, import_garment, refit_garment
from .scene.lighting import apply_light_preset
from .scene.materials import material
from .scene.snow import bake_snowfall, bake_snow_tracks
from .scene.take import Take, bake_take
from .scene.templates import TEMPLATES, camera, new_scene, starter
from .solver import Walk
from .solver.cmu import handshake_pair, load_cmu_motion
from .solver.hold import load_hold_motion
from .solver.dcgrasp import refine_hand_pose, sample_hand_surface
from .solver.dimos import JointMotion, load_joint_motion, load_waypoint_walk, waypoint_walk
from .solver.gnm import GNMBody
from .solver.load_motion import MassCarry
from .solver.acting import (ActingWalk, arm_in_arm, brush_lapel, palm_point, sleeve_reach,
                            slip_recovery, speech_reaction)
from .solver.footprints import Footfall, SnowTracks, snow_tracks, walk_footfalls
from .solver.pointing import PointingPose, point_at
from .solver.snow import Snowfall, settle_snow, sky_exposure, snowfall
from .ui import output, settings

audio, characters, core = engine.audio, engine.characters, engine.core
kinematics, library, runtime = engine.kinematics, engine.library, engine.runtime
studio, themes, validation = engine.studio, engine.themes, engine.validation
routes, resolve = engine.listCatalogRoutes, engine.resolveCatalog


def params(values=None, **kwargs):
    """Convert nested Python mappings to engine parameter objects."""
    return _to_js_obj(dict(values or {}, **kwargs), Obj)


def object_types(query=''):
    """Map matching object identifiers to sidebar labels."""
    from .ui.add import found
    return dict(found(query))


def add(kind, *, location=None, preset=None, movement=None, **settings_override):
    """Use the same model controls as the sidebar. Locations are in Blender coordinates."""
    context = bpy.context
    if kind not in options.OBJECTS and kind not in {'person','bookcase'}:
        raise ValueError(f'Unknown NEngine object {kind!r}')
    if movement is not None and kind != 'person':
        raise ValueError('Use movement only for a person')
    settings_to_apply = None
    if preset is not None or settings_override:
        if kind not in options.OPTION_TABLES:
            raise ValueError(f'{kind} does not use object presets')
        values = {**options.preset(kind,preset),**settings_override}
        settings_to_apply = options.validate(kind,values)
    cursor = context.scene.cursor
    saved = cursor.location.copy()
    try:
        if location is not None:
            cursor.location = location
        call = {'kind':kind}
        if movement is not None:
            call['movement'] = movement
        if bpy.ops.nengine.add(**call) != {'FINISHED'}:
            raise RuntimeError('Blender could not add this object')
        obj = context.object
        if settings_to_apply is not None:
            settings.apply(context,obj,kind,settings_to_apply,preset or '')
        return obj
    finally:
        cursor.location = saved


def animate(key, *, start=None, step=1, first_second=0., last_second=None, location=None,
            collection=None, progress=None, **parameters):
    """Create a playable native collection from a named activity or a custom Take."""
    if isinstance(key,Take):
        if parameters:
            raise ValueError('Pass planner parameters when constructing a custom take')
        take = key
    else:
        take = activity(key,**parameters)
    return bake_take(take,collection=collection,location=location,start=start,
                     step=step,first_second=first_second,last_second=last_second,progress=progress)


def check(scene=None, **config):
    """Run the unified motion check and return structured category and coverage results."""
    return check_motion(scene or bpy.context.scene,**config)


__all__ = ['engine','audio','characters','core','kinematics','library','runtime','studio',
           'themes','validation','output','capture','routes','resolve','load_catalogs',
           'three','Obj','undefined','params','object_types','add','activity','animate','GROUPS',
           'TITLES','TEMPLATES','camera','new_scene','starter','apply_light_preset','material',
           'Take','bake_take','GNMBody','bake_gnm_body','check','check_motion','ClearanceRule','FootConfig',
           'refine_hand_pose','sample_hand_surface','bind_garment','import_garment','refit_garment',
           'JointMotion','load_joint_motion','load_waypoint_walk','waypoint_walk','MassCarry',
           'handshake_pair','load_cmu_motion','load_hold_motion','search_motions','add_motion','add_stair_walk',
           'add_motion_sequence','check_outfit','check_fit',
           'IntentionalContact','SupportContactSpec','PointingPose','point_at',
           'Snowfall','settle_snow','sky_exposure','snowfall','bake_snowfall',
           'Walk','ActingWalk','speech_reaction','sleeve_reach','arm_in_arm','palm_point',
           'brush_lapel','slip_recovery','acting_take','attach_winter_wear',
           'StreetActor','street_actor','Footfall','footfall_cues','SnowTracks','snow_tracks','walk_footfalls','bake_snow_tracks',
           'frame_diorama','check_fixed_camera','check_staging','mix_camera_audio','sample_camera_audio']
