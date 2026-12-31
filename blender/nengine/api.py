# SPDX-License-Identifier: GPL-3.0-or-later
"""Public Python interface for NEngine in Blender's Text Editor and Console.

Use the native helpers here for Blender objects and actions. The engine namespaces
expose the procedural factories and planners, with source coordinates in metres
and Y up. bake_take converts an entire group into Blender's Z-up coordinates.
"""
import bpy

from . import capture, crew, options
from .checks.contacts import check_scene_contacts, check_solid_contacts, penetration_depth_mm
from .checks.posture import (
    HandSurface, audit_holds, audit_idle, audit_movement, judge_holds, neighbour_similarity,
    sample_joints,
)
from .checks.staging import check_staging
from .checks.motion import ClearanceRule, FootConfig, IntentionalContact, SupportContactSpec, check_motion
from .engine import index as engine
from .engine.core import three
from .engine.js import Obj, undefined
from .engine.runtime.routing_opt import load_catalogs
from .options.builder import _to_js_obj
from .scene.acting import acting_take
from .scene.atmosphere import add_atmosphere
from .scene.street_actor import StreetActor, street_actor
from .scene.diorama import check_fixed_camera, frame_diorama
from .scene.drinkware import (
    VESSELS, CavityVolume, add_saucer, add_vessel, attach_level_liquid, bake_level_liquid,
    capacity_ml, level_liquid_nodes, solve_liquid_level,
)
from .scene.spatial_audio import footfall_cues, mix_camera_audio, sample_camera_audio
from .scene.winter_wear import attach_winter_wear
from .scene.activities import GROUPS, TITLES, activity
from .scene.gnm import bake_gnm_body
from .scene.wardrobe import check_fit, check_outfit
from .scene.motion_library import add_motion, add_motion_sequence, add_stair_walk, search_motions
from .scene import dresser, garments, looks, patterns, tailor
from .scene.dresser import dress, measures as body_measures, neutral as neutral_pose
from .scene.garment import bind_garment, import_garment, refit_garment
from .scene.lighting import apply_light_preset, audit_lamp_lumens, night_shadows, spot_sphere_share
from .scene.look import color_grade, shadow_maps
from .scene.looks import Head
from .scene.made import made, tied
from .scene.render_speed import ShadowCache, cache_shadows, check_shadow_cache
from .scene.materials import material
from .scene.sea import (
    OPEN_HULL, bake_sea, check_floats, float_on, foam_patches, footing, glints as water_glints, horizon_profile,
    hull_foam, keep_dry, pace as wave_pace, ripple, sea_surface, splash, trails as water_trails,
)
from .scene.washing import hang_washing
from .scene.snow import bake_snowfall, bake_snow_tracks
from .scene.tailor import Piece, Table
from .scene.take import Take, bake_take
from .scene.templates import TEMPLATES, camera, new_scene, starter
from .scene.wind import Wind, blow, drift_leaf, hem_air, plume
from .solver import Walk, arm_clearance, hand_holds, hem, idle, natural_pose, person_grip, posture
from .solver.arm_clearance import Surface as ClothingSurface, outside as clear_arms_outside
from .solver.cmu import handshake_pair, load_cmu_motion
from .solver.hand_holds import (
    SIP_VESSELS, apply_sip, approach_hand, arm_for_grip, blend_hand, fit_person_grip, free_turn,
    grip_frame, head_to, level_held_frame, phone_arm, plan_sips, sip_vessel_frame, solve_hands,
)
from .solver.hold import load_hold_motion
from .solver.dcgrasp import refine_hand_pose, sample_hand_surface
from .solver.grasp_profiles import GRASP_PROFILES, fit_grasp, select_grasp
from .solver.dimos import JointMotion, load_joint_motion, load_waypoint_walk, waypoint_walk
from .solver.gnm import GNMBody
from .solver.hem import cage as hem_cage, swing as swing_hem
from .solver.idle import IdleConfig, IdlePlan, attach_idle
from .solver.load_motion import MassCarry
from .solver.movement import Bend, Gesture
from .solver.partners import Contact, Follow, alongside, lead, palm
from .solver.person import Person, skin as skin_person
from .solver.person_grip import Grip, PersonHand, Solid, close as close_grip
from .solver.posture import (
    Crouch, Linked, OnGround, Route, Run, Sit, Stand, Still, elbow_room, lean_on_hand, lower_between,
    space_bench_seats,
)
from .solver.acting import (ActingWalk, arm_in_arm, brush_lapel, palm_point, sleeve_reach,
                            slip_recovery, speech_reaction)
from .solver.footprints import Footfall, SnowTracks, snow_tracks, walk_footfalls
from .solver.pointing import PointingPose, point_at
from .solver.snow import Snowfall, settle_snow, sky_exposure, snowfall
from .solver.traffic import Pace, Traffic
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
           'themes','validation','output','capture','crew','routes','resolve','load_catalogs',
           'three','Obj','undefined','params','object_types','add','activity','animate','GROUPS',
           'TITLES','TEMPLATES','camera','new_scene','starter','apply_light_preset','audit_lamp_lumens',
           'night_shadows','spot_sphere_share','material',
           'add_atmosphere','color_grade','shadow_maps','ShadowCache','cache_shadows','check_shadow_cache',
           'bake_sea','wave_pace','horizon_profile','water_trails','water_glints','splash','foam_patches','OPEN_HULL','keep_dry','hang_washing',
           'sea_surface','float_on','check_floats','footing','hull_foam','ripple','Wind','blow','drift_leaf','hem_air','plume','made','tied',
           'VESSELS','add_vessel','add_saucer','capacity_ml','level_liquid_nodes','CavityVolume',
           'solve_liquid_level','attach_level_liquid','bake_level_liquid',
           'Take','bake_take','GNMBody','bake_gnm_body','check','check_motion','ClearanceRule','FootConfig',
           'dresser','garments','looks','patterns','tailor','dress','body_measures','neutral_pose','Head','Piece','Table',
           'Person','skin_person','hem','hem_cage','swing_hem','person_grip','PersonHand','Grip','Solid','close_grip',
           'posture','Stand','Sit','Crouch','Route','Run','OnGround','Linked','Still',
           'elbow_room','space_bench_seats','lean_on_hand','lower_between',
           'Pace','Traffic','Bend','Gesture','Follow','Contact','alongside','palm','lead',
           'arm_clearance','ClothingSurface','clear_arms_outside',
           'idle','IdleConfig','IdlePlan','attach_idle',
           'hand_holds','SIP_VESSELS','grip_frame','fit_person_grip','free_turn','arm_for_grip','phone_arm',
           'blend_hand','approach_hand','level_held_frame','head_to','sip_vessel_frame','plan_sips',
           'apply_sip','solve_hands',
           'sample_joints','audit_movement','audit_idle','neighbour_similarity','HandSurface','audit_holds','judge_holds',
           'check_scene_contacts','check_solid_contacts','penetration_depth_mm',
           'refine_hand_pose','sample_hand_surface','bind_garment','import_garment','refit_garment',
           'GRASP_PROFILES','fit_grasp','select_grasp',
           'JointMotion','load_joint_motion','load_waypoint_walk','waypoint_walk','MassCarry',
           'natural_pose','handshake_pair','load_cmu_motion','load_hold_motion','search_motions','add_motion','add_stair_walk',
           'add_motion_sequence','check_outfit','check_fit',
           'IntentionalContact','SupportContactSpec','PointingPose','point_at',
           'Snowfall','settle_snow','sky_exposure','snowfall','bake_snowfall',
           'Walk','ActingWalk','speech_reaction','sleeve_reach','arm_in_arm','palm_point',
           'brush_lapel','slip_recovery','acting_take','attach_winter_wear',
           'StreetActor','street_actor','Footfall','footfall_cues','SnowTracks','snow_tracks','walk_footfalls','bake_snow_tracks',
           'frame_diorama','check_fixed_camera','check_staging','mix_camera_audio','sample_camera_audio']
