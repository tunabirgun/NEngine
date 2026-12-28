# SPDX-License-Identifier: GPL-3.0-or-later
"""Asset Browser names and coloured EEVEE previews for the offline library export."""
import math
from pathlib import Path
import re
import tempfile

import bpy
from mathutils import Vector
import numpy as np

from ..library import LUMENS_PER_WATT, catalogue, import_asset
from ..scene.look import apply_look


HOMES = {
    'Rooms/Arches and columns': 'arch_kit',
    'Rooms/Shells': 'arch_shell architecture WindowInteriorBay',
    'Rooms/Interiors': 'indoor_settings IndoorSetting',
    'Rooms/Outdoor scenes': 'outdoor_settings OutdoorSetting',
    'Rooms/Doors and windows': 'door window HingedDoor GothicCasementWindow',
    'Rooms/Floors and paving': 'LooseFloorboard Parquet CobblestonePaving FlagstonePath',
    'Furniture/Storage': 'furniture gothic_study CabinetUnit DrawerUnit BottleShelf',
    'Furniture/Seating and beds': 'seating Seating Armchair LectureStool StudyChair HoverChair '
                                  'ParkBench StoneBench PianoBench DrumThrone BeanBag FeatherBed Pouf',
    'Furniture/Tables and desks': 'artisan_table Desk Bench Table Lectern SeatedCounter',
    'Furniture/Curtains and cushions': 'Curtain LinenCurtain Drape FloorCushion Pillow',
    'Furniture/Rugs and fittings': 'venue',
    'People/Birds': 'bird Raven',
    'People/Shoes': 'footwear',
    'Props/Books and writing': 'artisan_book written writing BookRow BookStack ClayTablet '
                               'FountainPen ManuscriptFolio Typewriter WaxSealKit InkTrace',
    'Props/Bags and boxes': 'bag CargoBarrel CargoCrate',
    'Props/Food and drink': 'prop SnackDish',
    'Props/Vessels': 'vessel Bottle Tumbler',
    'Props/Tools and cleaning': 'cleaning',
    'Props/Grooming': 'grooming',
    'Props/Games and sport': 'board_game sports ChessTableSet',
    'Props/Art and signs': 'sculpture FramedPortrait',
    'Props/Phones and screens': 'devices screens wall_control DisplayFace KeyField RotaryPhone',
    'Props/Instruments': 'music_instrument Cello ParlorGuitar Saxophone Trumpet UprightBass Violin',
    'Props/Clocks and machines': 'clock instrument mechanisms PocketWatch',
    'Props/Smoking': 'smoking Ashtray SmokingArticle',
    'Props/Sticks': 'stick',
    'Outdoors/Ground and water': 'terrain Shore Scree RockStrata DuneField River OpenWater',
    'Outdoors/Trees and plants': 'botanical_extended organics AccentTree AlpineConifer SculpturalTree',
    'Outdoors/Street furniture': 'outdoor',
    'Outdoors/Vehicles': 'vehicle Vehicle',
    'Outdoors/Trains and tracks': 'railway train TrainConsist',
    'Lighting/Lamps and candles': 'hanging_light candle_holder GlassLight ShadedTableLamp StoneLantern '
                                  'StreetLamp BankerLamp EmberLantern TallowCandle VictorianGasLamp '
                                  'DrippingChamberstick GothicCandelabrum GothicWallSconce ParlorOilLamp',
    'Lighting/Fireplaces': 'GothicFireplace',
    'Effects/Fire and sparks': 'Embers Fire FlameBody LivingFlameAndEmbers',
    'Effects/Smoke and breath': 'smoke Breath SmokePlume VaporPlume',
    'Effects/Rain and snow': 'Rainfall SnowBlanket Snowfall',
    'Effects/Wind and leaves': 'FallingLeaves TwilightFlyers',
    'Effects/Dust and light': 'DustDrift SunbeamDustMotes',
    'Effects/Water and waves': 'Drips FountainWater LiquidBody WaterRippleSurface',
}
PATHS = {key: path for path, keys in HOMES.items() for key in keys.split()}
ALIASES = {'bookcase': 'bookshelf shelves storage', 'sofa': 'couch', 'chair': 'seat',
           'lamp': 'light', 'candle': 'light', 'desk': 'table', 'case': 'storage',
           'train': 'railway', 'bicycle': 'bike', 'rug': 'carpet', 'guitar': 'music'}

_EYE = Vector((0.48, -1.0, 0.38)).normalized()
_RIGHT = Vector((-_EYE.y, _EYE.x, 0.0)).normalized()
_UP = _EYE.cross(_RIGHT)
_PARTICLE_KINDS = {'puff', 'vapor', 'smokeCloud', 'smokeSheet', 'streak', 'disc', 'ring', 'bead', 'slick', 'flame'}


def classify(route):
    *parents, leaf = route.split('/')
    key = leaf.removeprefix('create')
    label = re.sub(r'(?<=[a-z0-9])(?=[A-Z])|_', ' ', key).strip().title()
    normalized = label.replace(' ', '')
    path = PATHS.get(key) or PATHS.get(normalized)
    if not path and parents:
        group = parents[-1]
        if group in ('seating', 'furniture') and key.endswith(('Table', 'Desk', 'Workbench', 'DraftingBench')):
            path = PATHS['Table']
        else:
            path = PATHS[group]
    if not path:
        raise ValueError(f'Choose a catalog for {route}')
    return path, label


def describe(asset, path, label, route):
    asset.description = f'{label} in metres. {route}'
    words = (path.replace('/', ' ') + ' ' + label).lower().split()
    tags = {word for word in words if word != 'and'}
    for word in words:
        tags.update(ALIASES.get(word, '').split())
    for tag in sorted(tags):
        if tag not in asset.tags:
            asset.tags.new(tag)


def _is_animated_particle(obj):
    p = obj
    while p:
        if p.get('element') in _PARTICLE_KINDS or p.get('element') == 'transform':
            return True
        p = p.parent
    return False


def _sample_geometry(collection, graph):
    """Collect evaluated visible world coordinates for static solids, animated solids and particles."""
    solids, static_solids, particles, sizes, kinds = [], [], [], [], {}
    active_layers = 0
    density_sum = 0.0
    for orig in collection.objects:
        if orig.type != 'MESH' or orig.hide_render:
            continue
        ev = orig.evaluated_get(graph)
        me = ev.data
        if not len(me.vertices):
            continue
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        mat = np.array(ev.matrix_world, dtype=np.float32)
        world = co @ mat[:3, :3].T + mat[:3, 3]
        if 'Density' in me.attributes:
            dens = np.empty(len(me.vertices), dtype=np.float32)
            me.attributes['Density'].data.foreach_get('value', dens)
            mask = dens > 0.03
            if mask.any():
                active_layers += 1
                density_sum += float(dens[mask].sum())
                act = world[mask]
                particles.append(act)
                kind = orig.get('element', '')
                kinds[kind] = act
                if kind != 'smokeSheet' and len(act) >= 4 and len(act) % 4 == 0:
                    quads = act.reshape(-1, 4, 3)
                    diag = np.linalg.norm(quads[:, 2] - quads[:, 0], axis=1)
                    sizes.extend(diag[diag > 1e-4].tolist())
        else:
            solids.append(world)
            if not _is_animated_particle(orig):
                static_solids.append(world)
            ext = float(np.linalg.norm(world.max(0) - world.min(0)))
            if ext > 1e-4:
                sizes.append(ext)
    return solids, static_solids, particles, sizes, kinds, active_layers, density_sum


def _frame_bounds(solids, static_solids, particles, sizes, kinds, is_effect):
    """Choose camera target and orthographic span so both full models and volume effects read cleanly."""
    r_v = np.array(_RIGHT, dtype=np.float32)
    u_v = np.array(_UP, dtype=np.float32)
    e_v = np.array(_EYE, dtype=np.float32)

    # Non-effect assets (trains, rooms, outdoor scenes): frame on solid architecture/chassis
    # so trailing steam plumes or falling leaves do not shrink the subject into a corner.
    if not is_effect and static_solids:
        pts = np.vstack(static_solids)
        pu, pv, pw = pts @ r_v, pts @ u_v, pts @ e_v
        cu = float((pu.min() + pu.max()) * 0.5)
        cv = float((pv.min() + pv.max()) * 0.5)
        cw = float((pw.min() + pw.max()) * 0.5)
        span = max(float(pu.max() - pu.min()), float(pv.max() - pv.min()), 1e-4) * 1.15
        # Scattered flat scraps (e.g. Litter): crop tighter into the core cluster so pieces are legible.
        z_span = float(pts[:, 2].max() - pts[:, 2].min())
        xy_span = max(float(pts[:, 0].max() - pts[:, 0].min()), float(pts[:, 1].max() - pts[:, 1].min()))
        if len(static_solids) >= 3 and z_span < 0.025 * max(xy_span, 1e-4) and len(pts) > 200:
            span *= 0.55
            cu, cv = float(np.median(pu)), float(np.median(pv))
        all_pw = np.vstack(solids + particles) @ e_v
        depth_half = max(float(all_pw.max() - all_pw.min()) * 0.5, span * 0.5)
        return cu * _RIGHT + cv * _UP + cw * _EYE, span, depth_half

    all_pts = np.vstack(solids + particles)
    pu, pv, pw = all_pts @ r_v, all_pts @ u_v, all_pts @ e_v
    full_span = max(float(pu.max() - pu.min()), float(pv.max() - pv.min()), 1e-4)

    # Drip ripples sit far below a tiny overhead drop: frame the expanding ripple ring clearly.
    if not solids and 'ring' in kinds and 'bead' in kinds and len(kinds) == 2:
        ring_pts = kinds['ring']
        ru, rv, rw = ring_pts @ r_v, ring_pts @ u_v, ring_pts @ e_v
        r_span = max(float(ru.max() - ru.min()), float(rv.max() - rv.min()), 0.07)
        if full_span > r_span * 3.5:
            center = ((ru.min() + ru.max()) * 0.5) * _RIGHT + ((rv.min() + rv.max()) * 0.5) * _UP + ((rw.min() + rw.max()) * 0.5) * _EYE
            return center, r_span * 1.75, max(float(pw.max() - pw.min()) * 0.5, r_span)

    # Windblown horizontal dust streaks: crop to a dense mid-field window so trails read clearly.
    if not solids and set(kinds) == {'slick'} and full_span > 5.0:
        cu, cv, cw = float(np.median(pu)), float(np.median(pv)), float(np.median(pw))
        return cu * _RIGHT + cv * _UP + cw * _EYE, min(full_span * 0.55, 4.8), max(float(pw.max() - pw.min()) * 0.5, 2.5)

    med_elem = float(np.median(sizes)) if sizes else full_span
    max_elem = max(sizes) if sizes else full_span
    scattered = (len(solids) if solids and not particles else len(sizes))

    # Wide sparse curtains/flocks (rain, snow, leaves, flyers): crop a crisp readable cluster window.
    if scattered >= 6 and max_elem < full_span * 0.35 and full_span > med_elem * 22.0:
        if 'streak' in kinds and 'ring' in kinds:
            span = 1.25
            cv = float(np.percentile(pv, 24))
        elif 'disc' in kinds and len(kinds) == 1:
            span = 1.05
            cv = float(np.percentile(pv, 45))
        elif solids and not particles:
            span = max(med_elem * 11.5, min(full_span * 0.25, 1.15))
            cv = float(np.percentile(pv, 40))
        else:
            span = max(med_elem * 14.0, min(full_span * 0.32, 1.5))
            cv = float(np.percentile(pv, 42))
        cu = float(np.median(pu))
        cw = float(np.median(pw))
    elif solids and particles and full_span > 2.0:
        # Solid emitter + tall fading plume (e.g. Fire): keep the flame prominent while showing smoke.
        s_pts = np.vstack(solids)
        su, sv, sw = s_pts @ r_v, s_pts @ u_v, s_pts @ e_v
        s_span = max(float(su.max() - su.min()), float(sv.max() - sv.min()), 0.2)
        cu = float((su.min() + su.max()) * 0.5)
        cv_lo = float(sv.min())
        cv_hi = min(float(pv.max()), cv_lo + min(max(s_span * 2.6, 1.05), 1.9))
        cv = (cv_lo + cv_hi) * 0.5
        cw = float((sw.min() + sw.max()) * 0.5)
        span = max(cv_hi - cv_lo, float(su.max() - su.min())) * 1.15
    else:
        cu = float((pu.min() + pu.max()) * 0.5)
        cv = float((pv.min() + pv.max()) * 0.5)
        cw = float((pw.min() + pw.max()) * 0.5)
        span = full_span * (0.92 if set(kinds) == {'streak'} else 1.15)

    center = cu * _RIGHT + cv * _UP + cw * _EYE
    depth_half = max(float(pw.max() - pw.min()) * 0.5, span * 0.5)
    return center, span, depth_half


def render_preview(collection, path='', size=256, transparent=False, cycles=False):
    """Render a 256 px coloured EEVEE preview into collection.preview using a temporary scene."""
    window = bpy.context.window
    previous = window.scene if window else None
    scene = bpy.data.scenes.new('Preview')
    scene.render.film_transparent = transparent
    try:
        pixels = _preview_pixels(scene, collection, path, size, cycles)
    finally:
        if window:
            window.scene = previous
        objs = list(scene.collection.objects)  # light and camera; the asset is in a child collection
        bpy.data.batch_remove([d for d in (scene, *objs, *(o.data for o in objs), scene.world) if d])
    thumb = collection.preview_ensure()
    thumb.image_size = (size, size)
    thumb.image_pixels_float = pixels.tolist()


def _preview_pixels(scene, collection, path, size, cycles):
    if bpy.context.window:
        bpy.context.window.scene = scene

    scene.render.engine = 'CYCLES' if cycles else 'BLENDER_EEVEE'
    scene.cycles.samples, scene.cycles.device, scene.cycles.denoising_use_gpu = 64, 'CPU', False
    scene.render.fps = 60
    scene.frame_start = 1
    scene.frame_end = 360
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.eevee.taa_render_samples = 16
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    apply_look(scene, stops=-0.25, temperature=6500, transform='AgX')
    scene.view_settings.use_white_balance = False
    scene.collection.children.link(collection)

    is_effect = path.startswith('Effects/')
    has_particle = any(o.get('element') in _PARTICLE_KINDS for o in collection.objects)
    has_luminous = any(
        m and (m.get('unlit') or m.get('effect') or m.name.startswith('flame'))
        for o in collection.objects if o.type == 'MESH' for m in o.data.materials
    )
    # Luminous/pale effects sit on dark dusk slate; dark non-emissive effects sit on twilight blue-grey.
    dark_bg = is_effect and (has_particle or has_luminous or any(
        k in collection.name for k in ('Snow', 'Liquid', 'Water', 'Sunbeam')))
    twilight_bg = is_effect and not dark_bg

    world = bpy.data.worlds.new('PreviewWorld')
    scene.world = world
    nodes, links = world.node_tree.nodes, world.node_tree.links
    bg_cam = nodes['Background']
    bg_lit = nodes.new('ShaderNodeBackground')
    lp = nodes.new('ShaderNodeLightPath')
    mix = nodes.new('ShaderNodeMixShader')
    if dark_bg:
        bg_cam.inputs[0].default_value = (0.011, 0.014, 0.022, 1.0)
        bg_lit.inputs[0].default_value = (0.22, 0.24, 0.28, 1.0)
    elif twilight_bg:
        bg_cam.inputs[0].default_value = (0.12, 0.14, 0.19, 1.0)
        bg_lit.inputs[0].default_value = (0.34, 0.34, 0.36, 1.0)
    else:
        bg_cam.inputs[0].default_value = (0.17, 0.17, 0.18, 1.0)
        bg_lit.inputs[0].default_value = (0.34, 0.34, 0.35, 1.0)
    bg_cam.inputs[1].default_value = 1.0 / LUMENS_PER_WATT
    bg_lit.inputs[1].default_value = 1.0 / LUMENS_PER_WATT
    links.new(lp.outputs['Is Camera Ray'], mix.inputs[0])
    links.new(bg_lit.outputs[0], mix.inputs[1])
    links.new(bg_cam.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], nodes['World Output'].inputs['Surface'])

    light_scale = 0.72 if dark_bg else 1.0
    for name, energy, color, direction, angle, shadow in (
        ('PreviewKey', 3.0 * light_scale, (1.0, 0.98, 0.95), (-0.45, 0.65, -0.62), 28, True),
        ('PreviewFill', 1.3 * light_scale, (0.90, 0.94, 1.0), (0.70, 0.50, -0.45), 50, False),
        ('PreviewRim', 1.0 * light_scale, (1.0, 1.0, 1.0), (-0.20, -0.80, -0.55), 35, False),
    ):
        ld = bpy.data.lights.new(name, 'SUN')
        ld.energy = energy / LUMENS_PER_WATT
        ld.color = color
        ld.angle = math.radians(angle)
        ld.use_shadow = shadow
        lo = bpy.data.objects.new(name, ld)
        lo.rotation_euler = Vector(direction).to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(lo)

    cam_d = bpy.data.cameras.new('PreviewCam')
    cam_d.type = 'ORTHO'
    cam = bpy.data.objects.new('PreviewCam', cam_d)
    cam.rotation_euler = (-_EYE).to_track_quat('-Z', 'Y').to_euler()
    cam.location = _EYE * 10.0
    scene.collection.objects.link(cam)
    scene.camera = cam

    has_anim = any(
        o.get('element') or o.animation_data or (o.type == 'MESH' and o.data.shape_keys)
        for o in collection.objects
    )
    candidates = (30, 60, 90, 109, 150, 210, 270) if has_anim else (1,)
    best_score, best_frame = None, 1
    for frame in candidates:
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        _, _, _, _, _, layers, dens = _sample_geometry(collection, bpy.context.evaluated_depsgraph_get())
        score = (layers, dens)
        if best_score is None or score > best_score:
            best_score, best_frame = score, frame

    scene.frame_set(best_frame)
    bpy.context.view_layer.update()
    solids, static_solids, particles, sizes, kinds, _, _ = _sample_geometry(
        collection, bpy.context.evaluated_depsgraph_get(),
    )
    if not solids and not particles:
        raise ValueError(f'Asset {collection.name} has no visible geometry to preview')

    center, span, depth_half = _frame_bounds(solids, static_solids, particles, sizes, kinds, is_effect)
    dist = depth_half + max(span * 2.5, 0.5)
    cam.location = center + _EYE * dist
    cam_d.ortho_scale = span
    cam_d.clip_start = max(1e-4, dist - depth_half * 3.0 - span)
    cam_d.clip_end = dist + depth_half * 4.0 + span * 2.0
    bpy.context.view_layer.update()

    with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        scene.render.filepath = str(tmp_path)
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(str(tmp_path), check_existing=False)
        pixels = np.empty(size * size * 4, dtype=np.float32)
        img.pixels.foreach_get(pixels)
        bpy.data.images.remove(img)
    finally:
        tmp_path.unlink(missing_ok=True)
    return pixels


def convert(source, destination, row):
    path, label = classify(row['route'])
    collection = import_asset(source / (row['key'] + '.glb'), catalogue(destination, path), thumbnail=False)
    collection.name = label
    describe(collection.asset_data, path, label, row['route'])
    objects = [o for o in collection.objects if o.type == 'MESH' and not o.hide_render]
    collection.instance_offset.z = min((o.matrix_world @ v.co).z for o in objects for v in o.data.vertices)
    render_preview(collection, path, size=256)
    return collection
