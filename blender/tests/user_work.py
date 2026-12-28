# SPDX-License-Identifier: GPL-3.0-or-later
"""What a user made or changed by hand stays. Blender -b --python tests/user_work.py -- OUT [WORD], after the build stage.
With WORD only the cases with it in the title run."""
import json
from pathlib import Path
import sys
import tomllib
from traceback import extract_tb
from zipfile import ZipFile

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
import numpy as np

out = Path(sys.argv[sys.argv.index('--')+1]).resolve()
home = out/'user_work'
with ZipFile(out/'nengine.zip') as z:
    z.extractall(home/'nengine')
sys.path.insert(0, str(home))
import nengine
from nengine import own
from nengine.options import MATERIAL_CATALOG, OPTION_TABLES, encode, preset, sequence
from nengine.options.animation import connect, plan_for
from nengine.options.models import body_envelope
from nengine.scene import look, materials, translated
from nengine.scene.lighting import link_receivers
from nengine.scene.press import press
from nengine.scene.rig import object_in, skeleton, skin
from nengine.solver import Walk
from nengine.ui import settings, surface, work
from nengine.ui.presets import saved
from nengine.ui.settings import select

CASES = []
D = bpy.data


def case(title):
    return lambda run: CASES.append((title, run))


def ok(value, what):
    assert value, what


def refused(call, **options):
    try:
        return call(**options) == {'CANCELLED'}
    except RuntimeError:
        return True


def add(kind='person', movement='walk'):
    bpy.ops.nengine.add(kind=kind, movement=movement)
    return bpy.context.active_object


def body_of(rig):
    return next(c for c in rig.children if c.get('ne_body'))


def crate_of(rig):
    return next((c for c in rig.children if c.get('ne_carry')), None)


def bag(owner):
    anim = owner.animation_data
    return action_get_channelbag_for_slot(anim.action, anim.action_slot).fcurves


def first_key(owner):
    return bag(owner)[0].keyframe_points[0]


def reopen(name='user_work.blend'):
    path = str(home/name)
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    return path


def edited_walk():
    """A person whose generated keys were edited. The odd value finds them again."""
    rig = add()
    first_key(rig).co.y = 7.125
    return rig


def kept(value=7.125):
    return [a for a in D.actions for layer in a.layers for s in layer.strips for b in s.channelbags
            for c in b.fcurves for k in c.keyframe_points if k.co.y == value]


def draft_rig(gap=2):
    """A person as the starter room makes it, before the first operator adds fingers."""
    rest = Walk().pose(0)
    rig = skeleton(bpy.context, bpy.context.collection, rest.joints)
    body, _ = skin(bpy.context.collection, rig, rest)
    a, b = (object_in(bpy.context.collection, n, None) for n in ('Start', 'Finish'))
    b.location.y = -gap
    connect(rig, body, a, b)
    select(bpy.context, rig)
    bpy.context.view_layer.update()
    return rig


def wear_of(obj):
    return obj.data.materials[0].node_tree.nodes['Wear'].outputs[0].default_value


@case('1 a slider leaves edited walk keys in place')
def _():
    rig = edited_walk()
    rig.ne_walk.energy = 77
    ok(first_key(rig).co.y == 7.125, 'keys replaced')
    reopen()
    ok(kept(), 'keys lost on reopening')


@case('1 Update from Path makes new keys and the edited ones stay in the file')
def _():
    rig = edited_walk()
    rig.ne_walk.energy = 77
    ok(bpy.ops.nengine.motion(operation='PREVIEW') == {'FINISHED'}, 'refused')
    ok(first_key(rig).co.y != 7.125, 'no new keys')
    reopen()
    ok(kept(), 'keys lost on reopening')


@case('1 a bake does the same')
def _():
    rig = edited_walk()
    bpy.context.scene.render.fps = 60
    ok(bpy.ops.nengine.motion(operation='BAKE') == {'FINISHED'}, 'refused')
    reopen()
    ok(kept(), 'keys lost on reopening')


@case('2 an image of the same name stays in its material')
def _():
    image = D.images.new('Book Titles', 8, 8)
    mat = D.materials.new('Mine')
    node = mat.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = image
    mat.use_fake_user = True
    add('bookcase')
    ok(node.image and tuple(node.image.size) == (8, 8), 'image removed')
    count = len(D.images)
    add('bookcase')
    ok(len(D.images) == count, 'our own image is not shared')


@case('2 a node group of the same name stays as it is')
def _():
    group = D.node_groups.new('NE_RainPanes', 'ShaderNodeTree')
    mat = D.materials.new('Window')
    from nengine.library.shading import attach_rain_panes
    attach_rain_panes(mat, amount=1)
    ok(not len(group.nodes) and group.name == 'NE_RainPanes', 'group changed')
    used = [n.node_tree for n in mat.node_tree.nodes if n.type == 'GROUP']
    ok(used and group not in used, 'the empty group of the user was used')


@case('3 a crate linked in another scene stays there, with its edits')
def _():
    rig = add()
    bpy.ops.nengine.choose(kind='walk', choice='Carrying')
    crate, other = crate_of(rig), D.scenes.new('Other')
    other.collection.objects.link(crate)
    crate.data.vertices[0].co.x = 0.4375
    rig.ne_walk.weight = 0
    bpy.ops.nengine.choose(kind='walk', choice='Regular')
    ok(len(other.objects) == 1, 'the other scene lost it')
    ok(not any(o.get('ne_carry') for o in bpy.context.scene.objects), 'still carried here')
    rig.ne_walk.weight = 95
    ok([o for o in bpy.context.scene.objects if o.get('ne_carry')] == list(other.objects), 'another crate')
    ok(other.objects[0].data.vertices[0].co.x == 0.4375, 'edit lost')


@case('3 a crate that was put down is still there after reopening')
def _():
    rig = add()
    rig.ne_walk.weight = 95
    crate_of(rig).data.vertices[0].co.x = 0.4375
    rig.ne_walk.weight = 0
    reopen()
    rig = bpy.context.active_object
    rig.ne_walk.weight = 95
    ok(crate_of(rig).data.vertices[0].co.x == 0.4375, 'edit lost')
    ok(sum(bool(o.get('ne_carry')) for o in D.objects) == 1, 'more than one crate')


@case('4 Wear and Colour keep an edited shape')
def _():
    obj = add('bookcase')
    obj.data.vertices[0].co.x = 0.137
    obj.data.attributes.new('mine', 'FLOAT', 'POINT')
    obj.ne_bookcase.wear = 70
    obj.ne_bookcase.colour = (0.5, 0.1, 0.1)
    ok(abs(obj.data.vertices[0].co.x-0.137) < 1e-6 and 'mine' in obj.data.attributes, 'edits lost')
    ok(abs(wear_of(obj)-0.7) < 1e-6, 'wear has no effect')


@case('4 a new size is refused for an edited shape, and Rebuild keeps the old mesh in the file')
def _():
    obj = add('bookcase')
    obj.data.vertices[0].co.x = 0.137
    obj.ne_bookcase.width = 1.5
    ok(abs(obj.data.vertices[0].co.x-0.137) < 1e-6, 'edits lost')
    ok(refused(bpy.ops.nengine.choose, kind='bookcase', choice='Library'), 'preset not refused')
    ok(abs(obj.ne_bookcase.width-1.5) < 1e-6 and wear_of(obj) == 0, 'the refused preset left something behind')
    ok(bpy.ops.nengine.rebuild() == {'FINISHED'}, 'no rebuild')
    bpy.context.view_layer.update()
    ok(obj.dimensions.x > 1.4, 'not rebuilt')
    reopen()
    ok(any(abs(m.vertices[0].co.x-0.137) < 1e-6 for m in D.meshes if len(m.vertices)), 'edited mesh lost')


@case('4 the user\'s own material stays on the bookcase')
def _():
    obj = add('bookcase')
    mine = obj.data.materials[0] = D.materials.new('Mine')
    obj.ne_bookcase.wear = 40
    obj.ne_bookcase.width = 1.5
    ok(obj.data.materials[0] == mine and len(obj.data.materials) == 3, 'materials replaced')


@case('4 the user\'s own material on a person keeps its colour, and a preset sets only what it changes')
def _():
    rig = add()
    mesh = body_of(rig).data
    mine = mesh.materials[2] = D.materials.new('My Shirt')
    colour = mine.node_tree.nodes['Principled BSDF'].inputs['Base Color']
    colour.default_value = 0, 1, 0, 1
    trousers = mesh.materials[3].node_tree.nodes['Principled BSDF'].inputs['Base Color']
    trousers.default_value = 0, 0, 1, 1
    rig.ne_person.shirt = 0.5, 0.1, 0.1
    bpy.ops.nengine.choose(kind='person', choice='Tall')
    ok(mesh.materials[2] == mine and tuple(colour.default_value) == (0, 1, 0, 1), 'own material recoloured')
    ok(tuple(trousers.default_value) == (0, 0, 1, 1), 'a preset for the height resets the trousers')
    ok('Material' in rig['ne_refused']['person'], 'no message')
    rig.ne_person.trousers = 1, 0, 0
    now = mesh.materials[3].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value
    ok(tuple(now) == (1, 0, 0, 1), 'the slider has no effect')


@case('4 a chair keeps an edited shape, and Rebuild keeps the old mesh in the file')
def _():
    obj = add('armchair')
    weight = obj.modifiers.new('Personal corner weights', 'WEIGHTED_NORMAL')
    weight.weight = 17
    obj.modifiers.new('Triangulate my export','TRIANGULATE')
    mods = [(m.name,m.type) for m in obj.modifiers]
    name = obj.name
    obj.data.vertices[0].co.x = 0.137
    obj.ne_armchair.width = 0.8
    ok(abs(obj.data.vertices[0].co.x-0.137) < 1e-6, 'edits lost')
    ok('Rebuild' in obj['ne_refused']['armchair'], 'no message')
    prior = settings.read(obj, 'armchair'), obj.get('ne_presets','{}')
    choice = 'Low Wide Velvet & Ebony'
    ok(choice in settings.choices(obj,'armchair'), 'missing live chair preset')
    try:
        bpy.ops.nengine.choose(kind='armchair', choice=choice)
    except RuntimeError as error:
        ok('edited by hand' in str(error),str(error))
    else:
        raise AssertionError('The edited chair accepted the preset')
    ok((settings.read(obj,'armchair'),obj.get('ne_presets','{}')) == prior, 'preset did not roll back')
    ok(bpy.ops.nengine.rebuild() == {'FINISHED'} and not obj['ne_refused'].get('armchair'), 'no rebuild')
    bpy.context.view_layer.update()
    ok(abs(obj.dimensions.x-0.8) < 0.002 and obj.data.has_custom_normals, 'not rebuilt')
    ok([(m.name,m.type) for m in obj.modifiers]==mods and weight.weight==17, 'modifiers changed')
    reopen()
    obj = D.objects[name]
    ok([(m.name,m.type) for m in obj.modifiers]==mods and obj.modifiers[0].weight==17, 'modifier not saved')
    ok(any(abs(m.vertices[0].co.x-0.137) < 1e-6 for m in D.meshes if len(m.vertices)), 'edited mesh lost')


@case('4 a chair keeps the user\'s material, an edited one, modifiers and an added slot')
def _():
    obj = add('armchair')
    before = [s.name for s in obj.material_slots]
    mine = obj.data.materials[0] = D.materials.new('Mine')
    feet = obj.data.materials[1]
    feet.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.77
    extra = D.materials.new('Extra')
    obj.data.materials.append(extra)
    obj.modifiers.clear()
    obj.ne_armchair.width = 0.8
    ok(list(obj.data.materials) == [mine, feet, extra] and not obj.modifiers, f'{before} replaced on a new size')
    ok(not obj['ne_refused'].get('armchair'), 'a message without a reason')
    obj.ne_armchair.cover = 'Velvet'
    obj.ne_armchair.wood = 'Oak'
    ok(list(obj.data.materials) == [mine, feet, extra], 'replaced on a new finish')
    ok('Material' in obj['ne_refused']['armchair'], 'no message')


@case('4 a chair takes the sliders of a material along to a new finish')
def _():
    obj = add('armchair')
    name = obj.name
    def check_wear():
        for mat in obj.data.materials:
            expected = 63 if mat['ne_slot_part'].endswith('.foot') else 80
            ok(mat.ne_material.wear == expected, 'the slider went back')
            ok(mat.node_tree.nodes['NE_SurfaceAdjust'].inputs['Wear'].default_value == expected, 'shader changed')
            ok(own.inputs(mat)['material']['wear'] == expected, 'saved wear changed')
    for mat in obj.data.materials:
        mat.ne_material.wear = 63 if mat['ne_slot_part'].endswith('.foot') else 80
    obj.ne_armchair.cover = 'Velvet'
    check_wear()
    obj.ne_armchair.wood = 'Oak'
    ok({m['ne_material'] for m in obj.data.materials} == {'velvet', 'oak'}, 'the finish has no effect')
    check_wear()
    ok(not obj['ne_refused'].get('armchair'), 'a message without a reason')
    reopen()
    obj = D.objects[name]
    check_wear()


@case('safe edit keeps only intentional controls across finishes, including after reload')
def _():
    from nengine.scene.materials import material
    chair = add('armchair')
    name = chair.name
    def wood():
        return next(m for m in chair.data.materials if m.get('ne_slot_part','').endswith('.foot'))
    def compare(target, polish=None):
        actual, fresh = wood(), material(target)
        ok(actual['ne_material'] == target, 'unchanged finish')
        for key in ('polish', 'knots', 'wear', 'tone', 'roughness'):
            wanted = polish if key == 'polish' and polish is not None else getattr(fresh.ne_material, key)
            ok(abs(getattr(actual.ne_material, key)-wanted)<1e-5, (target, key, wanted, getattr(actual.ne_material,key)))
        ok(not own.changed(actual), 'changed mark')
    chair.ne_armchair.wood = 'Oak'
    compare('oak')
    wood().ne_material.polish = 71
    chair.ne_armchair.wood = 'Walnut'
    compare('walnut', 71)
    reopen()
    chair = D.objects[name]
    chair.ne_armchair.wood = 'Oak'
    compare('oak', 71)
    wood().ne_material.polish = own.inputs(wood())['material_defaults']['polish']
    chair.ne_armchair.wood = 'Walnut'
    compare('walnut')
    wood().name = 'Kept by name'
    chair.ne_armchair.wood = 'Oak'
    ok(wood().name == 'Kept by name', 'renamed wood lost')


@case('safe edit changes the finish of a duplicate without changing the original')
def _():
    original = add('armchair')
    def foot(obj):
        return next(m for m in obj.data.materials if m.get('ne_slot_part', '').endswith('.foot'))
    first = foot(original)
    for linked in (False, True):
        copy = original.copy()
        if not linked:
            copy.data = original.data.copy()
        bpy.context.scene.collection.objects.link(copy)
        copy.ne_armchair.wood = 'Oak'
        ok(foot(original) == first and first['ne_material']=='walnut', 'the original changed')
        ok(copy.data != original.data and foot(copy)['ne_material']=='oak', ('duplicate stuck',linked))
    obj = add('armchair')
    ok(obj.data.materials[0] == foot(obj), 'unexpected base slot')
    obj.data.materials.pop(index=0)
    # Removing a used slot also changes the face indices. That is a hand
    # edit and the new finish must wait until an explicit rebuild.
    old = obj.data
    obj.ne_armchair.cover = 'Velvet'
    ok(obj.data == old and len(old.materials)==1 and 'Rebuild' in obj['ne_refused']['armchair'], 'lost the hand edit')
    ok(bpy.ops.nengine.rebuild() == {'FINISHED'} and obj.data != old, 'failed to rebuild the edited slots')
    ok(sorted(m.get('ne_material') for m in obj.data.materials) == ['velvet', 'walnut'], 'misplaced surviving slot')
    ok(old.use_fake_user and old.materials[0]['ne_material']=='leather', 'edited mesh lost its surviving slot')


@case('safe edit separates a rebuilt mesh from its archived materials')
def _():
    chair = add('armchair')
    old = chair.data
    old.vertices[0].co.x = 0.137
    first = old.materials[0]
    before = first.ne_material.wear
    ok(bpy.ops.nengine.rebuild() == {'FINISHED'}, 'rebuild refused')
    new = chair.data.materials[0]
    ok(new != first, 'referenced the old material')
    new.ne_material.wear = 77
    ok(first.ne_material.wear == before and new.ne_material.wear == 77, 'changed both materials')


@case('4 a chair keeps object-linked overrides, empty slots and the selected material')
def _():
    obj=add('armchair')
    name=obj.name
    mine=D.materials.new('Personal upholstery')
    own_name=mine.name
    obj.material_slots[1].link='OBJECT'
    obj.material_slots[1].material=mine
    obj.data.materials.append(None)
    obj.active_material_index=1
    def check_slots():
        ok(len(obj.material_slots)==3 and obj.active_material_index==1,'changed slot count or selection')
        slot=obj.material_slots[1]
        ok(slot.link=='OBJECT' and slot.material==D.materials[own_name],'lost object-level override')
        ok(obj.material_slots[2].material is None,'lost empty material slot')
    obj.ne_armchair.width=.84
    check_slots()
    obj.ne_armchair.cover='Velvet'
    check_slots()
    ok('Material' in obj['ne_refused']['armchair'],'override hidden without notice')
    obj.data.vertices[0].co.x=.22
    obj.ne_armchair.width=.78
    ok(bpy.ops.nengine.rebuild()=={'FINISHED'},'chair rebuild failed')
    check_slots()
    reopen()
    obj=D.objects[name]
    check_slots()


@case('4 a chair shows a new finish, with the look of the scene, and leaves no old material behind')
def _():
    bpy.ops.nengine.walk()
    scene = bpy.context.scene
    obj = add('armchair')
    scene.ne_look.varnish_and_leather = False
    for wood in ('Oak', 'Ebony'):
        ok(bpy.ops.nengine.choose(kind='armchair', choice='Low Wide Velvet & Ebony') == {'FINISHED'}, 'preset')
        obj.ne_armchair.wood = wood
        feet = next((m for m in obj.data.materials if m['ne_material'] == wood.lower()), None)
        ok(feet, f'no {wood}')
        ok(feet.node_tree.nodes['Varnish and leather'].outputs[0].default_value == 0, 'the look is missing')
    reopen()
    names = [m.name for m in D.materials if m.get('ne_material') in ('oak', 'walnut', 'mahogany', 'velvet', 'leather')]
    ok(names == ['velvet'], names)


@case('5 pressing leaves other shape keys and their Action in place')
def _():
    rig, cube = draft_rig(), D.objects['Cube']
    body = body_of(rig)
    body.shape_key_add(name='Basis')
    key = body.shape_key_add(name='Crease')
    key.value = 0.25
    key.keyframe_insert('value', frame=1)
    keys = body.data.shape_keys
    action = keys.animation_data.action
    cube.location.z = -25
    bpy.context.view_layer.update()
    press(rig, body, [cube], 1, 2)
    ok(keys.animation_data.action == action and len(keys.key_blocks) == 2, 'changed without contact')
    hips = rig.matrix_world @ rig.pose.bones['hips'].head
    under = min((body.matrix_world @ v.co).z for v in body.data.vertices
                if any(body.vertex_groups[g.group].name == 'hips' for g in v.groups))
    cube.scale, cube.location = (0.4, 0.4, 0.1), (hips.x, hips.y, under+0.02-0.1)
    bpy.context.view_layer.update()
    for _ in range(2):
        press(rig, body, [cube], 1, 2)
        ok(keys.animation_data.action == action and bag(keys).find('key_blocks["Crease"].value'), 'Action replaced')
        ok(len(keys.key_blocks) == len(bag(keys))+1 > 2, 'no contact keys, or keys twice')


@case('6 a collection of the same name keeps its objects')
def _():
    mine = D.collections.new('Light excludes')
    bpy.context.scene.collection.children.link(mine)
    mine.objects.link(D.objects['Cube'])
    for _ in range(2):
        used = link_receivers(D.objects['Light'], [D.objects['Camera']])
    ok(list(mine.objects) == [D.objects['Cube']], 'emptied')
    ok(list(used.objects) == [D.objects['Camera']] and len(D.collections) == 3, 'more collections than needed')


@case('6 the user\'s world stays in the file')
def _():
    scene, world = bpy.context.scene, bpy.context.scene.world
    count = len(world.node_tree.nodes)
    world.node_tree.nodes['Background'].inputs[1].default_value = 7
    look.hemisphere_light(scene, scene.collection, (1, 1, 1), (0, 0, 0))
    ok(len(world.node_tree.nodes) == count and world.node_tree.nodes['Background'].inputs[1].default_value == 7, 'cleared')
    name = world.name
    reopen()
    ok(name in D.worlds, 'lost on reopening')


@case('7 a refused update changes nothing')
def _():
    rig = draft_rig(gap=0)
    body = body_of(rig)
    before = len(rig.data.bones), len(body.data.vertices), tuple(rig.location), len(D.actions), len(D.objects)
    ok(refused(bpy.ops.nengine.motion, operation='PREVIEW'), 'not refused')
    now = len(rig.data.bones), len(body.data.vertices), tuple(rig.location), len(D.actions), len(D.objects)
    ok(before == now, (before, now))
    ok(refused(bpy.ops.nengine.choose, kind='walk', choice='Carrying'), 'preset not refused')
    ok(rig.ne_walk.weight == 0 and rig.ne_walk.speed == rig.ne_walk.bl_rna.properties['speed'].default, 'settings changed')
    ok(len(rig.data.bones) == before[0], 'the preset changed the rig')


@case('7 operators refuse the wrong object instead of failing')
def _():
    select(bpy.context, D.objects['Cube'])
    ok(not bpy.ops.nengine.motion.poll() and not bpy.ops.nengine.asset.poll(), 'offered for a cube')
    ok(refused(bpy.ops.nengine.choose, kind='walk', choice='Old'), 'preset not refused')


@case('8 each scene reads its own depth passes')
def _():
    a = bpy.context.scene
    b = D.scenes.new('Second')
    for scene, value in ((a, 30), (b, 40), (a, 50)):
        scene.ne_look.finish_line_strength = value
    reopen()
    for scene in D.scenes:
        effect, = scene.compositor_effects
        ok(effect.node_group.nodes['NE_Finish_RLayers'].scene == scene, f'{scene.name} reads another scene')
    ok(len([g for g in D.node_groups if g.name.startswith('NE_Finish')]) == 2, 'groups pile up')


@case('8 a copied scene gets its own reader on rendering and on loading')
def _():
    bpy.ops.nengine.walk()
    a = bpy.context.scene
    b = a.copy()
    group = a.compositor_effects[0].node_group
    ok(b.compositor_effects[0].node_group == group, 'the copy starts with its own group already')
    look.own_readers()
    ok(a.compositor_effects[0].node_group == group, 'the original lost its group')
    c = a.copy()
    reopen()
    for scene in (s for s in D.scenes if s.compositor_effects):
        effect, = scene.compositor_effects
        ok(effect.node_group.nodes['NE_Finish_RLayers'].scene == scene, f'{scene.name} reads another scene')


@case('9 the starter scene has the look its panel shows, and new objects follow it')
def _():
    bpy.ops.nengine.walk()
    scene = bpy.context.scene
    ok(settings.follows(scene, 'look') and scene.eevee.use_raytracing and len(scene.compositor_effects) == 1, 'look not applied')
    scene.ne_look.varnish_and_leather = False
    floor = next(m for m in D.objects['Floor'].data.materials)
    coat = floor.node_tree.nodes['Principled BSDF'].inputs['Coat Weight']
    ok(coat.default_value == 0, 'the switch has no effect')
    bpy.ops.object.select_all(action='DESELECT')
    case = add('bookcase')
    mat = case.data.materials[0] = materials.material('oak')
    settings.follow_look(scene, case)
    ok(mat.node_tree.nodes['Varnish and leather'].outputs[0].default_value == 0, 'a new object ignores the look')


@case('9 the look leaves materials and lamps of the user alone')
def _():
    scene = bpy.context.scene
    mine = D.materials.new('Oak')
    shader = mine.node_tree.nodes['Principled BSDF']
    bump = mine.node_tree.nodes.new('ShaderNodeBump')
    bump.inputs['Distance'].default_value = 0.5
    D.objects['Cube'].data.materials[0] = mine
    lamp = D.objects['Light']
    lamp.name, lamp.data.use_shadow, lamp.data.shadow_soft_size = 'Lamp', False, 0
    bpy.ops.nengine.choose(kind='look', choice='As Film')
    bpy.ops.nengine.choose(kind='look')
    ok(shader.inputs['Coat Weight'].default_value == 0 and abs(bump.inputs['Distance'].default_value-0.5) < 1e-6, 'material changed by its name')
    ok(not lamp.data.use_shadow and lamp.data.shadow_soft_size == 0, 'lamp changed by its name')


@case('9 a line adjustment changes the line only')
def _():
    scene = bpy.context.scene
    mist = scene.world.mist_settings
    mist.start = 3
    scene.ne_look.finish_line_strength = 30
    ok(mist.start == 3, 'the first adjustment resets the mist')
    scene.render.use_motion_blur = scene.camera.data.dof.use_dof = True
    scene.cycles.diffuse_bounces = 9
    mist.depth = 40
    lamp = D.objects['Light']
    lamp.name, lamp.data.shadow_soft_size = 'Lamp', 0.77
    scene.ne_look.finish_line_strength = 40
    ok(scene.render.use_motion_blur and scene.camera.data.dof.use_dof, 'blur or depth of field off')
    ok(scene.cycles.diffuse_bounces == 9 and (mist.start, mist.depth) == (3, 40), 'bounces or mist reset')
    ok(abs(lamp.data.shadow_soft_size-0.77) < 1e-6, 'lamp reset')
    bpy.ops.nengine.choose(kind='look', choice='Stormy')
    ok(scene.render.use_motion_blur and scene.camera.data.dof.use_dof, 'a preset turns blur or depth of field off')


@case('9 a material slider changes one value only')
def _():
    mat = materials.material('oak')
    adjust = mat.node_tree.nodes['NE_SurfaceAdjust'].inputs
    adjust['Dirt'].default_value = 33
    mat.ne_material.tone = 120
    mat.ne_material.roughness = 70
    values = [adjust[n].default_value for n in ('Tone', 'Roughness Opt', 'Dirt')]
    ok(np.allclose(values, (120, 70, 33)), values)


@case('10 a carried crate goes with the asset, appended into another file')
def _():
    rig = add()
    bpy.ops.nengine.choose(kind='walk', choice='Carrying')
    hat = object_in(bpy.context.collection, 'Hat', D.meshes.new('Hat'))
    hat.parent = rig
    bpy.ops.nengine.asset()
    for obj in D.collections['Person and Walk'].objects:
        ok(obj.name not in bpy.context.scene.objects and obj.parent not in (rig,), 'tied to the original')
    path = reopen('asset.blend')
    bpy.ops.wm.read_factory_settings()
    with D.libraries.load(path) as (_, new):
        new.collections = ['Person and Walk']
    bpy.context.scene.collection.children.link(new.collections[0])
    parts = new.collections[0].objects
    rig = next(o for o in parts if o.type == 'ARMATURE')
    crate = crate_of(rig)
    ok(crate is not None and any(o.name.startswith('Hat') for o in parts), 'crate or hat missing')
    ok(crate in list(parts) and body_of(rig).modifiers['Walker'].object == rig, 'not remapped')
    bpy.context.scene.frame_set(1)
    a = crate.matrix_world.translation.copy()
    bpy.context.scene.frame_set(60)
    ok((crate.matrix_world.translation-a).length > 0.5, 'the crate does not move')
    select(bpy.context, rig)
    actions = len(D.actions)
    rig.ne_walk.speed = 1.5
    ok(len(D.actions) == actions, 'the appended walk is not known as untouched')
    first_key(rig).co.y = 7.125
    rig.ne_walk.speed = 1.3
    ok(first_key(rig).co.y == 7.125, 'an edit after appending is lost')


@case('11 moving props keep scale and visibility')
def _():
    from nengine.engine.core.three import BoxGeometry, Group, Mesh, MeshStandardMaterial
    group = Group()
    names = 'going', 'coming', 'never', 'plain'
    parts = [Mesh(BoxGeometry(1, 1, 1), MeshStandardMaterial()) for _ in names]
    for name, part in zip(names, parts):
        part.name = name
        group.add(part)
    parts[1].visible = parts[2].visible = False

    class Clip:
        end = 3

        def show(self, t):
            parts[0].visible, parts[1].visible = t < 2, t >= 1.5
            for part in parts:
                part.position.x = t
            parts[0].scale.x = 1+t

    made = {o.name: o for o in translated.objects(group, bpy.context.collection, Clip())}
    ok(set(made) == {'going', 'coming', 'plain'}, sorted(made))
    seen = []
    for k in range(7):
        bpy.context.scene.frame_set(1+k//2, subframe=k % 2/2)
        ok(abs(made['going'].scale.x-1-k/2) < 1e-4, f'scale {made["going"].scale.x} at {k/2}')
        seen.append((not made['going'].hide_render, not made['coming'].hide_render, not made['plain'].hide_viewport))
    ok(seen == [(k < 4, k >= 3, True) for k in range(7)], seen)
    ok({c.data_path for c in bag(made['plain'])} == {'location', 'rotation_quaternion'}, 'needless curves')


@case('12 an edited body is measured again')
def _():
    rig = add()
    body = body_of(rig)
    before = body_envelope(rig).hips
    for v in body.data.vertices:
        v.co *= 1.1
    ok(body_envelope(rig).hips != before, 'old measure')
    ok(plan_for(rig), 'no plan')


@case('13 the walk follows start frame and frame rate, and leaves the end of the shot')
def _():
    scene = bpy.context.scene
    scene.render.fps, scene.frame_start, scene.frame_end = 24, 101, 900
    rig = add()
    first, last = rig.animation_data.action.curve_frame_range
    ok(first == 101, f'preview starts at {first}')
    scene.frame_set(130)
    ok(bpy.ops.nengine.motion(operation='BAKE') == {'FINISHED'}, 'refused')
    start, end = rig.animation_data.action.curve_frame_range
    ok(start == 101 and abs(end-last) < 1e-3, (start, end, last))
    ok(scene.frame_end == 900, f'scene ends at {scene.frame_end}')
    ok(scene.frame_current == 130, 'the current frame jumped')
    report = json.loads(rig['ne_status'])
    ok(not report['codes'] and report['strides'] >= 2, report)


@case('14 a level path below zero passes the sole check')
def _():
    rig = add()
    rig.ne_start.location.z = rig.ne_finish.location.z = -1
    bpy.context.view_layer.update()
    bpy.context.scene.render.fps = 60
    bpy.ops.nengine.motion(operation='BAKE')
    ok(abs(rig.location.z+1) < 1e-6, 'not on the path')
    report = json.loads(rig['ne_status'])
    ok(report['soleDepth'] < 2 and not report['codes'], report)


@case('15 a renamed track still takes updates')
def _():
    rig = add()
    bpy.ops.nengine.motion(operation='EDIT')
    track, = rig.animation_data.nla_tracks
    track.name = 'Main Path'
    correction, before = rig.animation_data.action, track.strips[0].frame_end
    rig.ne_walk.speed = 0.6
    ok(track.strips[0].frame_end > before+10, 'not updated')
    ok(rig.animation_data.action == correction and len(rig.animation_data.nla_tracks) == 1, 'corrections touched')
    bpy.ops.nengine.motion(operation='EDIT')
    ok(len(rig.animation_data.nla_tracks) == 1, 'a second track')


@case('16 a failed preview leaves the scene as it was')
def _():
    from nengine.options.catalogs import render_preview
    scene = bpy.context.window.scene
    counts = [len(x) for x in (D.scenes, D.objects, D.worlds, D.lights, D.cameras)]
    try:
        render_preview(D.collections.new('Empty'))
    except ValueError:
        pass
    ok(bpy.context.window.scene == scene, 'the temporary scene is active')
    ok(counts == [len(x) for x in (D.scenes, D.objects, D.worlds, D.lights, D.cameras)], 'leftovers')


@case('17 sliders change no mode, selection or rig')
def _():
    rig = draft_rig()
    select(bpy.context, D.objects['Cube'])
    before = len(rig.data.bones), len(body_of(rig).data.vertices)
    rig.ne_person.height = 1.9
    rig.ne_person.shirt = (1, 0, 0)
    rig.ne_walk.energy = 60
    ok((len(rig.data.bones), len(body_of(rig).data.vertices)) == before, 'bones or body rebuilt by a slider')
    ok(bpy.context.selected_objects == [D.objects['Cube']], 'selection changed')
    ok(rig.animation_data.action, 'no walk')


@case('22 the same value changes nothing, and previews do not pile up')
def _():
    rig = add()
    rig.ne_walk.energy = 52
    action, count = rig.animation_data.action, len(D.actions)
    first_key(rig).co.y = 7.125
    for _ in range(3):
        rig.ne_walk.energy = 52
    ok(first_key(rig).co.y == 7.125, 'rebuilt for the same value')
    first_key(rig).co.y = 0
    bpy.ops.nengine.motion(operation='PREVIEW')
    for value in range(20, 30):
        rig.ne_walk.energy = value
    ok(len([a for a in D.actions if not a.users]) == 0, f'{len(D.actions)} Actions, some unused')


@case('22 one colour leaves the other colours alone')
def _():
    rig = add()
    shirt = body_of(rig).data.materials[2].node_tree.nodes['Principled BSDF'].inputs['Base Color']
    shirt.default_value = (0.1, 0.9, 0.1, 1)
    rig.ne_person.trousers = (0, 0, 1)
    rig.ne_person.build = 90
    now = body_of(rig).data.materials[2].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value
    ok(abs(now[1]-0.9) < 1e-6, 'shirt recoloured')


@case('23 a compositor value does not search the scene')
def _():
    scene = bpy.context.scene
    scene.ne_look.finish_line_strength = 30
    searched, search = [], look._iter_scene_objects
    look._iter_scene_objects = lambda s: searched.append(1) or search(s)
    try:
        scene.ne_look.finish_line_strength = 40
        scene.ne_look.finish_highlight_cap = 80
    finally:
        look._iter_scene_objects = search
    ok(not searched, f'{len(searched)} searches')


@case('23 a chosen range can be checked')
def _():
    rig = add()
    scene = bpy.context.scene
    scene.render.fps = 60
    bpy.ops.nengine.motion(operation='PREVIEW')
    scene.use_preview_range, scene.frame_preview_start, scene.frame_preview_end = True, 60, 80
    frames, step = [], bpy.app.handlers.frame_change_post
    step.append(lambda s, g: frames.append(s.frame_current))
    try:
        ok(bpy.ops.nengine.motion(operation='CHECK') == {'FINISHED'}, 'refused')
    finally:
        step.clear()
    ok({60, 80} <= set(frames) and all(f in range(60, 81) or f == scene.frame_current for f in frames), sorted(set(frames)))


@case('24 the manifest declares file access')
def _():
    manifest = tomllib.loads((home/'nengine'/'blender_manifest.toml').read_text())
    text = manifest.get('permissions', {}).get('files', '')
    ok(text and len(text) <= 64 and not text.endswith('.'), text)


@case('25 author, licence and copyright of an asset are left to the user')
def _():
    obj = add('bookcase')
    bpy.ops.nengine.asset()
    meta = next(o for o in D.objects if o.asset_data).asset_data
    ok(not (meta.author or meta.license or meta.copyright), (meta.author, meta.license, meta.copyright))
    ok(not obj.asset_data and len(meta.tags), 'wrong object, or no tags')


@case('21 the path fields and the crate are explained')
def _():
    rows = bpy.types.Object.bl_rna.properties
    ok(all('0.5' in rows[n].description and 'level' in rows[n].description for n in ('ne_start', 'ne_finish')), 'path')
    walk = settings.GROUPS['walk'].bl_rna.properties['weight'].description
    ok('crate' in walk and '50' in walk, walk)


@case('undo and redo bring back edits, and untouched keys stay known')
def _():
    rig = add()
    name = rig.name
    bpy.ops.ed.undo_push(message='Added')
    rig.ne_walk.energy = 70
    bpy.ops.ed.undo_push(message='Slider')
    first_key(D.objects[name]).co.y = 7.125
    bpy.ops.ed.undo_push(message='Hand edit')
    bpy.ops.nengine.motion(operation='PREVIEW')
    bpy.ops.ed.undo_push(message='Update')
    ok(kept(), 'edited keys lost')
    bpy.ops.ed.undo()
    ok(first_key(D.objects[name]).co.y == 7.125, 'undo does not bring the edit back')
    bpy.ops.ed.undo()
    rig = D.objects[name]
    count = len(D.actions)
    rig.ne_walk.energy = 30
    ok(len(D.actions) == count and first_key(rig).co.y != 7.125, 'untouched keys not known after undo')
    bpy.ops.ed.undo_push(message='Again')
    bpy.ops.ed.undo()
    bpy.ops.ed.redo()
    ok(D.objects[name].ne_walk.energy == 30, 'redo')


@case('saving and reopening keeps the knowledge of what is untouched')
def _():
    rig, shelf = add(), add('bookcase')
    names = rig.name, shelf.name
    reopen()
    rig, shelf = (D.objects[n] for n in names)
    count = len(D.actions), len(D.meshes)
    rig.ne_walk.energy = 30
    shelf.ne_bookcase.width = 1.5
    bpy.context.view_layer.update()
    ok((len(D.actions), len(D.meshes)) == count and shelf.dimensions.x > 1.4, 'not updated in place')
    first_key(rig).co.y = 7.125
    shelf.data.vertices[0].co.x = 0.137
    reopen()
    rig, shelf = (D.objects[n] for n in names)
    rig.ne_walk.energy = 40
    shelf.ne_bookcase.width = 1.2
    ok(first_key(rig).co.y == 7.125 and abs(shelf.data.vertices[0].co.x-0.137) < 1e-6, 'edits lost')


@case('one object linked in two scenes')
def _():
    rig, shelf = add(), add('bookcase')
    other = D.scenes.new('Other')
    for obj in (rig, *rig.children, shelf):
        other.collection.objects.link(obj)
    shelf.ne_bookcase.width = 1.5
    rig.ne_walk.weight = 95
    crate = crate_of(rig)
    other.collection.objects.link(crate)
    rig.ne_walk.weight = 0
    ok(crate.name in other.objects and crate.name not in bpy.context.scene.objects, 'crate')
    ok(len(other.objects) == 4 and shelf.name in other.objects and rig.name in other.objects, 'links lost')
    ok(shelf.data.users == 1 and rig.animation_data.action, 'data')


def walks_and_turns():
    """A person who walks, turns to the right and walks on, with a rest before, between and after."""
    rig = add(movement='idle')
    for kind, name in (('walk', ''), ('turn', 'Right'), ('walk', 'Hurried')):
        bpy.ops.nengine.move(kind=kind, choice=name)
    return rig


def steps_of(rig):
    return sequence.read(rig)[0]


def edit_step(rig, k, value=7.125):
    action = steps_of(rig)[k].old
    action_get_channelbag_for_slot(action, action.slots[0]).fcurves[0].keyframe_points[0].co.y = value
    return action


def state(rig):
    """What a refused or cancelled movement must leave as it was."""
    track = rig.animation_data.nla_tracks[0] if rig.animation_data.nla_tracks else None
    strips = [(s.frame_start, s.frame_end, s.action.name, own.digest(s.action)) for s in track.strips] if track else []
    return strips, len(D.objects), len(D.actions), rig.ne_step, rig['ne_status'], tuple(rig.location)


@case('sequence: keys edited in one movement stay while others are changed, added, removed and baked')
def _():
    rig = walks_and_turns()
    edited = edit_step(rig, 1)
    rig.ne_step = 5
    rig.ne_walk.energy = 20
    bpy.ops.nengine.move(kind='turn')
    bpy.ops.nengine.steps(operation='REMOVE')
    rig.ne_step = 0
    bpy.context.scene.render.fps = 60
    ok(bpy.ops.nengine.motion(operation='BAKE') == {'FINISHED'}, 'refused')
    steps = steps_of(rig)
    ok(steps[1].old == edited and kept(), 'the edited movement was replaced')
    ok(all(s.old['ne_final'] for k, s in enumerate(steps) if k != 1), 'not all others are baked')
    rig.ne_step = 1
    rig.ne_walk.energy = 90
    ok(steps_of(rig)[1].old == edited and 'by hand' in rig['ne_refused']['walk'], 'a slider replaced it')
    bpy.ops.nengine.motion(operation='PREVIEW')
    ok(steps_of(rig)[1].old != edited, 'no new keys')
    reopen()
    ok(kept(), 'keys lost on reopening')


@case('sequence: edited keys move along when the movement before them changes')
def _():
    rig = walks_and_turns()
    path, k = 'pose.bones["handR"].location', 5
    action = steps_of(rig)[k].old
    action_get_channelbag_for_slot(action, action.slots[0]).fcurves.find(path, index=0).keyframe_points[0].co.y = 0.0625
    rig.ne_finish  # of the last walk
    first = steps_of(rig)[1].needs['ne_finish']
    first.location.y -= 0.4
    bpy.context.view_layer.update()
    rig.ne_step = 1
    before = list(action['ne_place'])
    bpy.ops.nengine.motion(operation='PREVIEW')
    after = steps_of(rig)[k].old
    ok(after == action and abs(after['ne_place'][2]-before[2]) > 0.3, 'did not follow')
    ok(kept(0.0625) and own.changed(action), 'edit lost or taken for ours')


@case('sequence: a refused movement changes nothing and leaves no marker')
def _():
    rig = walks_and_turns()
    before = state(rig)
    ok(refused(bpy.ops.nengine.move, kind='walk', choice='Carrying'), 'not refused')
    ok(state(rig) == before, 'something changed')
    rig.ne_step = 2
    before = state(rig)
    ok(refused(bpy.ops.nengine.steps, operation='REMOVE') and state(rig) == before, 'the rest between two movements')


@case('sequence: strips of the user on the same track are refused')
def _():
    rig = walks_and_turns()
    mine = D.actions.new('Mine')
    mine.slots.new('OBJECT', rig.name)
    track = rig.animation_data.nla_tracks[0]
    track.strips.new('Mine', 5000, mine)
    before = state(rig) if all(s.action for s in track.strips) else None
    ok(refused(bpy.ops.nengine.move, kind='turn'), 'not refused')
    ok(state(rig) == before and 'Mine' in track.strips, 'something changed')


@case('sequence: work in the background can be cancelled, fail or finish')
def _():
    class Job:
        def __init__(self, end):
            self.state, self.error, self.text, self.left, self.last = 'running', '', 'Walk step 1 of 9, 0 s', 3, end

        def poll(self):
            self.left -= 1
            if not self.left:
                self.state, self.error = self.last, 'The chair is too low'
            return self.state == 'running'

        def close(self):
            self.state = 'cancelled'

        def finish(self, context):
            sequence.add(context, *self.wanted)

    rig, begin = walks_and_turns(), work.begin
    before = state(rig)
    try:
        for end in ('cancelled', 'failed', 'done'):
            job = Job(end)

            def later(context, *wanted):
                job.wanted = wanted
                return job
            work.begin = later
            done = refused(bpy.ops.nengine.move, kind='turn')
            if end == 'done':
                ok(not done and steps_of(rig)[-2].kind == 'turn', 'not put into the scene')
            else:
                ok(done and state(rig) == before, end + ' changed something')
    finally:
        work.begin = begin


@case('sequence: baking works with the last of two walks chosen, and can be stopped between two movements')
def _():
    rig = walks_and_turns()
    ok(rig.ne_step == 5, 'the new one is not chosen')
    job = work.bake(bpy.context, rig)
    job.poll()
    job.poll()
    job.close()
    baked = [k for k, s in enumerate(steps_of(rig)) if s.old['ne_final']]
    ok(5 in baked and 1 not in baked, f'baked {baked}, not one after the other')
    ok(rig.ne_step == 5 and rig.ne_finish == steps_of(rig)[5].needs['ne_finish'], 'another one is chosen now')
    ok(bpy.ops.nengine.motion(operation='BAKE') == {'FINISHED'} and rig.ne_step == 5, 'refused')
    ok(not json.loads(rig['ne_status'])['codes'], rig['ne_status'])


@case('sequence: choosing a movement shows its settings, also after reopening and undo')
def _():
    rig = walks_and_turns()
    name, speeds = rig.name, (1.12, 1.85)
    for again in range(2):
        for k, speed in zip((1, 5), speeds):
            rig.ne_step = k
            ok(abs(rig.ne_walk.speed-speed) < 1e-5 and rig.ne_finish == steps_of(rig)[k].needs['ne_finish'], 'shows another one')
        reopen()
        rig = D.objects[name]
    bpy.ops.ed.undo_push(message='Before')
    bpy.ops.nengine.steps(operation='REMOVE')
    bpy.ops.ed.undo_push(message='Removed')
    bpy.ops.ed.undo()
    ok([s.kind for s in steps_of(D.objects[name])] == ['idle', 'walk', 'idle', 'turn', 'idle', 'walk', 'idle'], 'undo')


@case('sequence: a rest and an automatic turn do not take the preset of another movement')
def _():
    rig = add(movement='idle')
    bpy.ops.nengine.move(kind='idle', choice='Watching')
    bpy.ops.nengine.move(kind='walk')
    bpy.ops.nengine.move(kind='turn', choice='Around')
    for k, name in ((0, 'Watching'), (2, 'Relaxed'), (0, 'Watching'), (4, 'Relaxed')):
        rig.ne_step = k
        ok(settings.base(rig, 'idle') == (name, preset('idle', name)), f'{k}: {settings.base(rig, "idle")[0]}')
    rig.ne_step = 2
    bpy.ops.nengine.reset(kind='idle')
    ok(rig.ne_idle.way == 'Relaxed', 'reset to the preset of another one')


@case('sequence: walks to markers are made anew after the person was moved by hand')
def _():
    rig = walks_and_turns()
    end = steps_of(rig)[5].needs['ne_finish'].matrix_world.translation.copy()
    rig.location.x += 0.5
    bpy.context.view_layer.update()
    rig.ne_step = 0
    rig.ne_idle.breath = 50
    ok((sequence.end_of(rig).translation-end).length < 0.02, 'ends beside its marker')


@case('sequence: the walk of the starter room goes on, also after its keys were edited')
def _():
    for edited in (False, True):
        bpy.ops.nengine.walk()
        rig = next(o for o in bpy.context.scene.objects if o.get('ne_kind') == 'person')
        select(bpy.context, rig)
        if edited:
            action = edit_step(rig, 0)
        bpy.ops.nengine.move(kind='turn')
        bpy.ops.nengine.choose(kind='turn', choice='Right')
        bpy.ops.nengine.move(kind='walk')
        ok([s.kind for s in steps_of(rig)] == ['walk', 'idle', 'turn', 'idle', 'walk', 'idle'], 'not in order')
        ok(not edited or steps_of(rig)[0].old == action, 'the edited keys are gone')
        strips = rig.animation_data.nla_tracks[0].strips
        places = []
        for frame in (strips[0].frame_end-1, strips[1].frame_start+1):
            bpy.context.scene.frame_set(round(frame))
            places.append(rig.evaluated_get(bpy.context.evaluated_depsgraph_get()).pose.bones['hips'].matrix.translation.copy())
        ok((places[1]-places[0]).length < 0.05, f'jumps {(places[1]-places[0]).length:.2f} m')
        far = (rig.ne_finish.matrix_world.translation-rig.matrix_world @ places[0]).to_2d().length
        ok(2.5 < far < 3.5, f'the next walk ends {far:.1f} m away')


@case('sequence: an asset has its own markers')
def _():
    rig = walks_and_turns()
    bpy.ops.nengine.asset()
    copy = next(o for c in D.collections if c.asset_data for o in c.objects if o.get('ne_kind') == 'person')
    ours, theirs = ({o for s in steps_of(r) for o in s.needs.values() if o} for r in (rig, copy))
    ok(len(theirs) == 2 and not ours & theirs, 'shares markers with the original')


@case('sequence: a turn that a walk needs comes and goes with it')
def _():
    rig = add(movement='idle')
    bpy.ops.nengine.move(kind='walk')
    aside = object_in(bpy.context.collection, 'There', None)
    aside.location = 3, -3, 0
    aside.select_set(True)
    bpy.context.view_layer.update()
    bpy.ops.nengine.move(kind='walk')
    ok([s.kind for s in steps_of(rig)] == ['idle', 'walk', 'idle', 'turn', 'idle', 'walk', 'idle'], 'no turn')
    ok(rig.ne_finish == aside, 'the selected object is not the end')
    rig.ne_step = 3
    ok(refused(bpy.ops.nengine.steps, operation='REMOVE'), 'the walk would begin to the wrong side')
    rig.ne_step = 5
    bpy.ops.nengine.steps(operation='REMOVE')
    ok([s.kind for s in steps_of(rig)] == ['idle', 'walk', 'idle'], 'the turn is still there')


@case('presets of the user are there in a new file, with a mark for changes and a way back')
def _():
    obj = add('bookcase')
    bpy.ops.nengine.remove_preset(kind='bookcase', title='Hall / ground floor')
    obj.ne_bookcase.width = 1.5
    ok(settings.base(obj, 'bookcase') == ('Classic', preset('bookcase')), 'does not know what it came from')
    ok(bpy.ops.nengine.save_preset(kind='bookcase', title='Hall / ground floor') == {'FINISHED'}, 'not saved')
    bpy.ops.wm.read_factory_settings()
    obj = add('bookcase')
    ok('Hall / ground floor' in saved(bpy.context.scene, 'bookcase'), 'lost in a new file')
    bpy.ops.nengine.choose(kind='bookcase', choice='Hall / ground floor', saved=True)
    ok(abs(obj.ne_bookcase.width-1.5) < 1e-6, 'not used')
    obj.ne_bookcase.width, obj.ne_bookcase.height = 1.1, 1.3
    bpy.ops.nengine.reset(kind='bookcase', field='height')
    ok(abs(obj.ne_bookcase.height-2) < 1e-6 and abs(obj.ne_bookcase.width-1.1) < 1e-6, 'one field')
    bpy.ops.nengine.remove_preset(kind='bookcase', title='Hall / ground floor')
    reopen()
    obj = bpy.context.active_object
    bpy.ops.nengine.reset(kind='bookcase')
    ok(abs(obj.ne_bookcase.width-1.5) < 1e-6, 'the way back needs the file of the preset')


@case('presets that an older version kept in the scene are still there')
def _():
    obj = add('bookcase')
    entry = bpy.context.scene.ne_saved.add()
    entry.kind, entry.name = 'bookcase', 'From before'
    entry.text = encode('bookcase', 'From before', {**preset('bookcase'), 'width': 1.25})
    ok(bpy.ops.nengine.choose(kind='bookcase', choice='From before', saved=True) == {'FINISHED'}, 'refused')
    ok(abs(obj.ne_bookcase.width-1.25) < 1e-6, 'no effect')


@case('a preset goes to all selected objects of the kind, and an edited one stays')
def _():
    a, b, c = add('bookcase'), add('bookcase'), add('bookcase')
    b.data.vertices[0].co.x = 0.137
    for obj in (a, b, c):
        obj.select_set(True)
    ok(bpy.ops.nengine.choose(kind='bookcase', choice='Library') == {'FINISHED'}, 'refused')
    ok([round(o.ne_bookcase.width, 3) for o in (a, b, c)] == [1.8, 1, 1.8], 'not all, or the edited one too')
    ok(abs(b.data.vertices[0].co.x-0.137) < 1e-6, 'edit lost')


@case('the design comes back with one button, and line sets and lamps of the user stay')
def _():
    scene, rig = bpy.context.scene, add()
    bpy.ops.nengine.choose(kind='look')
    mine = scene.view_layers[0].freestyle_settings.linesets.new('Mine')
    scene.ne_look.outline_width, scene.ne_look.outline_colour = 5, (1, 0, 0)
    lamp = D.objects['Light']
    lamp.data.energy = 123
    rig.ne_walk.speed, rig.ne_walk.energy, rig.ne_person.shirt = 0.6, 80, (1, 0, 0)
    ok(bpy.ops.nengine.restore() == {'FINISHED'}, 'refused')
    ink = next(s.linestyle for s in scene.view_layers[0].freestyle_settings.linesets if s.linestyle and 'ne_ink' in s.linestyle)
    ok(abs(ink.thickness-1.95) < 1e-5 and max(ink.color) < 0.03 and scene.render.use_freestyle, 'outlines')
    ok(mine.show_render and lamp.data.energy == 123, 'something of the user was changed')
    ok(abs(rig.ne_walk.speed-1.12) < 1e-5 and rig.ne_walk.energy == 80, 'pace')
    ok(np.allclose(rig.ne_person.shirt, preset('person')['shirt']), 'colours')
    scene.ne_look.outline = False
    ok(scene.render.use_freestyle and mine.show_render, 'the lines of the user are off too')


@case('a light brings its own lamps, and those of the user, their world and exposure stay or come back')
def _():
    scene, lamp, world = bpy.context.scene, D.objects['Light'], bpy.context.scene.world
    view, energy = scene.view_settings, lamp.data.energy
    view.exposure, view.view_transform = 0.5, 'Standard'
    scene.ne_look.finish_line_strength = 30
    ok('ne_light_preset' not in scene and scene.world == world and view.exposure == 0.5, 'the look changed the light')
    for name in ('Evening', 'Day'):
        ok(bpy.ops.nengine.choose(kind='light', choice=name) == {'FINISHED'}, 'refused')
        ok(abs(view.exposure) < 3 and lamp.data.energy == energy and lamp.name in scene.objects, 'the lamp of the user burns out')
        ok(len([o for o in scene.objects if o.type == 'LIGHT']) == 5 and scene.world != world, 'lamps')
    bpy.ops.nengine.choose(kind='look', choice='Stormy')
    ok(scene['ne_light_preset'] == 'Day' and scene.ne_look.finish_line_strength == 20, 'the look changed the light')
    reopen()
    scene = bpy.context.scene
    ok(bpy.ops.nengine.own_light() == {'FINISHED'} and not bpy.ops.nengine.own_light.poll(), 'refused')
    ok(scene.world.name == 'World' and abs(scene.view_settings.exposure-0.5) < 1e-6 and scene.view_settings.view_transform == 'Standard', 'not as before')
    ok([o.name for o in D.objects if o.type == 'LIGHT'] == ['Light'], 'lamps are left')


@case('a lamp of the light that was changed by hand stays in the file, and a copied scene has its own lamps')
def _():
    scene = bpy.context.scene
    bpy.ops.nengine.choose(kind='light')
    key = next(o for o in scene.objects if o.name.endswith('Key'))
    key.data.energy, name = 12, key.name
    scene.ne_light.light_strength = 150
    ok(len([o for o in scene.objects if o.name.startswith('NE_')]) == 4 and key.name not in scene.objects, 'two keys, or none')
    copy = scene.copy()
    settings.apply(bpy.context, copy, 'light', {**preset('light'), 'light_strength': 50.})
    ok(not {o for o in scene.objects if o.type=='LIGHT' and o.name.startswith('NE_')}.intersection(copy.objects),
        'a copied scene still shares a preset lamp')
    energies = [sorted(round(o.data.energy, 2) for o in s.objects if o.name.startswith('NE_')) for s in (scene, copy)]
    ok(np.allclose(energies[0], np.multiply(energies[1], 3), atol=0.02), energies)
    reopen()
    ok(D.objects[name].data.energy == 12, 'lost on reopening')


@case('safe edit retains renamed, animated and shared preset lamps after replacement or removal')
def _():
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene, other = bpy.context.scene, D.scenes.new('Other')
    def lamps():
        return [o for o in scene.objects if o.get('ne_light_preset')]
    apply_light_preset(scene, 'Calm')
    marked = lamps()
    ok(len(marked)==4,'missing lamps')
    renamed, keyed, linked, edited = marked
    renamed.name = 'My reference light'
    keyed.keyframe_insert('location', frame=1)
    other.collection.objects.link(linked)
    edited.data.exposure = 2.75
    names = [o.name for o in marked]
    energy = linked.data.energy
    apply_light_preset(scene, 'Day')
    ok(all(n not in scene.objects for n in names), 'edited lamps still in the rig')
    ok(linked.name in other.objects and linked.data.energy == energy, 'other scene changed')
    shared = lamps()[-1]
    shared_name = shared.name
    other.collection.objects.link(shared)
    apply_light_preset(scene, 'Candlelight')
    ok(shared_name in other.objects, 'lamp deleted from another scene')
    edited_data = lamps()[0]
    edited_data.data.name = 'Personal light data'
    remove_light_preset(scene)
    ok(not lamps() and shared_name in other.objects,'removing the rig changed the other scene')
    reopen()
    ok(D.objects[names[1]].animation_data.action, 'lost keys')
    ok(D.objects[names[3]].data.exposure == 2.75, 'lost exposure')
    ok(all(n in D.objects for n in names) and 'Personal light data' in D.lights, 'lost edits')
    ok(shared_name in D.scenes['Other'].objects, 'lost the shared lamp')


@case('safe edit switches local duplicates and keeps other scenes independent')
def _():
    from nengine.scene.lighting import apply_light_preset, mark_practical, remove_light_preset
    scene = bpy.context.scene
    other = D.scenes.new('Elsewhere')
    def practical(name):
        obj = D.objects.new(name, D.lights.new(name, 'POINT'))
        scene.collection.objects.link(obj)
        obj.data.energy = 40
        mark_practical(obj, 'lamp')
        return obj
    shared, grouped, multiple = [practical(n) for n in ('Dupe', 'Group', 'Linked')]
    scene.collection.objects.link(shared.copy())
    second = D.collections.new('In both')
    scene.collection.children.link(second)
    second.objects.link(grouped)
    other.collection.objects.link(multiple.copy())
    mixed, conflict = practical('Also a manual light'), practical('Two purposes')
    manual = D.objects.new('Handmade', mixed.data)
    scene.collection.objects.link(manual)
    window = conflict.copy()
    scene.collection.objects.link(window)
    window['ne_practical'] = 'window'
    legacy = practical('Legacy')
    legacy.data['ne_lamp_state'] = '|'.join(legacy.data['ne_lamp_state'].split('|')[:8])
    apply_light_preset(scene, 'Day')
    ok(shared.data.energy==0 and grouped.data.energy==0 and legacy.data.energy==0, 'daylight switch')
    ok(multiple.data.energy==40, 'changed the other scene')
    ok(manual.data.energy==40 and window.data.energy==40, 'changed an independent consumer')
    apply_light_preset(scene, 'Candlelight')
    ok(shared.data.energy>0 and grouped.data.energy>0, 'lost the base intensity')
    ok(multiple.data.energy==40, 'changed linked light')
    ok(manual.data.energy==40 and window.data.energy==40, 'roles with different gains were mixed')
    remove_light_preset(scene)
    ok(all(o.data.energy==40 for o in (shared, grouped, multiple, mixed, conflict, legacy)), 'incorrect restoration')


@case('safe edit restores a shared light when its last active preset is removed')
def _():
    from nengine.scene.lighting import apply_light_preset, light_preset_note, mark_practical, remove_light_preset
    scene = bpy.context.scene
    lamp = D.objects.new('Practical', D.lights.new('Practical', 'POINT'))
    scene.collection.objects.link(lamp)
    lamp.data.energy = 18
    mark_practical(lamp, 'candle')
    apply_light_preset(scene, 'Day')
    twin = scene.copy()
    apply_light_preset(twin, 'Candlelight')
    ok('shared' in light_preset_note(twin).lower(), 'missing notice for protected lights')
    remove_light_preset(scene)
    ok(lamp.data.energy == 0 and twin.objects[lamp.name] == lamp, 'broke an active preset in the copy')
    remove_light_preset(twin)
    ok(lamp.data.energy == 18 and twin.objects[lamp.name] == lamp, 'last preset left the lamp dark')
    D.scenes.remove(twin)
    for before in (True, False):
        if before:
            lamp.data.use_fake_user = True
        apply_light_preset(scene, 'Day')
        ok(lamp.data.energy == 0, 'fake user unexpectedly prevented use of the lamp')
        lamp.data.use_fake_user = True
        remove_light_preset(scene)
        ok(lamp.data.energy == 18 and lamp.data.use_fake_user, 'fake user prevented restoration')
        lamp.data.use_fake_user = False
    apply_light_preset(scene, 'Day')
    manual = D.objects.new('Additional consumer', lamp.data)
    scene.collection.objects.link(manual)
    remove_light_preset(scene)
    ok(manual.data == lamp.data and lamp.data.energy == 18, 'unmarked consumer froze the preset')
    D.objects.remove(manual)
    apply_light_preset(scene, 'Day')
    lamp.data.energy = 7
    remove_light_preset(scene)
    ok(lamp.data.energy == 7, 'restored over a hand edit')


@case('safe edit restores a shared practical regardless of removal order with an unmarked consumer')
def _():
    from nengine.scene.lighting import apply_light_preset, mark_practical, remove_light_preset
    scene = bpy.context.scene
    lamp = D.objects.new('Marked', D.lights.new('Lamp data', 'POINT'))
    scene.collection.objects.link(lamp)
    lamp.data.energy = 18
    mark_practical(lamp, 'lamp')
    for owner_last in (False, True):
        apply_light_preset(scene, 'Day')
        ok(lamp.data.energy == 0, 'day did not switch the lamp')
        other = D.scenes.new('Handmade scene')
        handmade = D.objects.new('Handmade', lamp.data)
        other.collection.objects.link(handmade)
        apply_light_preset(other, 'Calm')
        for target in ((other, scene) if owner_last else (scene, other)):
            remove_light_preset(target)
        ok(lamp.data.energy == 18 and lamp.data == handmade.data, 'a consumer without a switch kept the lamp dark')
        D.objects.remove(handmade)
        D.scenes.remove(other)


@case('safe edit restores a shared emitter and protects lights used by collection instances')
def _():
    from nengine.scene.lighting import apply_light_preset, mark_practical, remove_light_preset
    scene = bpy.context.scene
    mat = D.materials.new('Flame')
    if not mat.node_tree:
        mat.use_nodes = True
    emission = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Emission Strength']
    emission.default_value = 6
    def mesh(name):
        data = D.meshes.new(name)
        data.from_pydata([(0,0,0), (1,0,0), (0,1,0)], [], [(0,1,2)])
        data.materials.append(mat)
        obj = D.objects.new(name, data)
        scene.collection.objects.link(obj)
        return obj
    flame = mesh('Marked flame')
    mark_practical(flame, 'candle')
    apply_light_preset(scene, 'Day')
    ok(emission.default_value == 0, 'emission stayed on')
    mesh('Handmade')
    remove_light_preset(scene)
    ok(emission.default_value == 6, 'shared material stayed dark')
    kit = D.collections.new('Light source')
    scene.collection.children.link(kit)
    lamp = D.objects.new('Indirectly shared', D.lights.new('Indirectly shared', 'POINT'))
    kit.objects.link(lamp)
    lamp.data.energy = 18
    mark_practical(lamp, 'lamp')
    other = D.scenes.new('Instance user')
    inst = D.objects.new('Mounted light', None)
    inst.instance_type = 'COLLECTION'
    inst.instance_collection = kit
    other.collection.objects.link(inst)
    apply_light_preset(scene, 'Day')
    ok(lamp.data.energy == 18 and emission.default_value == 6, 'affected a different consumer')
    remove_light_preset(scene)
    ok(lamp.data.energy == 18, 'instance changed on removal')


@case('safe edit retains custom fields and a hand-wired light shader')
def _():
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    apply_light_preset(scene, 'Calm')
    lamp, graph, data, clean = [o for o in scene.objects if o.get('ne_light_preset')]
    lamp['switch'] = 7
    data.data['fixture'] = 'Personal fixture'
    tree = graph.data.node_tree
    detail = tree.nodes.new('ShaderNodeTexNoise')
    detail.name = 'Flicker'
    target = next(n for n in tree.nodes if n.type=='EMISSION')
    tree.links.new(detail.outputs[0], target.inputs['Strength'])
    names = [o.name for o in (lamp, graph, data, clean)]
    remove_light_preset(scene)
    reopen()
    ok(D.objects[names[0]]['switch']==7 and D.objects[names[2]].data['fixture']=='Personal fixture', 'custom fields lost')
    ok(D.objects[names[1]].data.node_tree.nodes['Flicker'].outputs[0].is_linked, 'lost shader wiring')
    ok(names[3] not in D.objects, 'stock light left in file')


@case('safe edit reuses intact older preset lights without leaving extra copies')
def _():
    from nengine.scene.lighting import apply_light_preset
    scene = bpy.context.scene
    apply_light_preset(scene, 'Calm')
    lamps = [o for o in scene.objects if o.get('ne_light_preset')]
    for obj in lamps:
        del obj['ne_preset_state']
        del obj.data['ne_light_graph']
        obj.data['ne_lamp_state'] = '|'.join(obj.data['ne_lamp_state'].split('|')[:8])
    apply_light_preset(scene, 'Calm')
    ok(all(o in list(scene.objects) and 'ne_preset_state' in o for o in lamps), 'untouched lamps replaced')
    ok(len([o for o in D.objects if o.get('ne_light_preset')]) == len(lamps), 'extra copies remain')


@case('safe edit retains socket edits in lighting rigs saved before graph stamps')
def _():
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    apply_light_preset(scene, 'Calm')
    strength, colour, muted, control = [o for o in scene.objects if o.get('ne_light_preset')]
    names = [o.name for o in (strength, colour, muted, control)]
    for obj in (strength, colour, muted, control):
        del obj['ne_preset_state']
        del obj.data['ne_light_graph']
        obj.data['ne_lamp_state'] = '|'.join(obj.data['ne_lamp_state'].split('|')[:8])
    def emitter(obj):
        return next(n for n in obj.data.node_tree.nodes if n.type == 'EMISSION')
    emitter(strength).inputs['Strength'].default_value = 3.25
    emitter(colour).inputs['Color'].default_value[0] = .5
    emitter(muted).mute = True
    remove_light_preset(scene)
    reopen()
    ok(emitter(D.objects[names[0]]).inputs['Strength'].default_value == 3.25, 'lost strength edit')
    ok(emitter(D.objects[names[1]]).inputs['Color'].default_value[0] == .5, 'lost colour edit')
    ok(emitter(D.objects[names[2]]).mute and names[3] not in D.objects, 'legacy stock detection')


@case('safe edit protects light output switches and properties missing from older stamps')
def _():
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    apply_light_preset(scene, 'Calm')
    link, target, specular, exposure = [o for o in scene.objects if o.get('ne_light_preset')]
    names = [o.name for o in (link, target, specular, exposure)]
    for obj in (target, specular, exposure):
        del obj['ne_preset_state']
        del obj.data['ne_light_graph']
        obj.data['ne_lamp_state'] = '|'.join(obj.data['ne_lamp_state'].split('|')[:8])
    link.data.node_tree.links[0].is_muted = True
    next(n for n in target.data.node_tree.nodes if n.type == 'OUTPUT_LIGHT').target = 'CYCLES'
    specular.data.specular_factor = .25
    exposure.data.exposure = 1.5
    remove_light_preset(scene)
    reopen()
    ok(D.objects[names[0]].data.node_tree.links[0].is_muted, 'lost link state')
    ok(next(n for n in D.objects[names[1]].data.node_tree.nodes if n.type == 'OUTPUT_LIGHT').target == 'CYCLES',
       'lost shader target')
    ok(D.objects[names[2]].data.specular_factor == .25, 'lost specular strength')
    ok(D.objects[names[3]].data.exposure == 1.5, 'lost exposure')


@case('safe edit distinguishes a flickering light from a changed driver')
def _():
    from nengine.scene.flames import candle_flame
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    candle_flame(scene.collection, scene=scene, flicker=28.)
    ld = next(o.data for o in scene.objects if o.type == 'LIGHT' and o.get('ne_flame_part') == 'light')
    driver = next(fc for fc in ld.animation_data.drivers if fc.data_path == 'energy')
    apply_light_preset(scene, 'Candlelight')
    scene.frame_set(7)
    power = ld.energy
    ok(power > 0 and ld.exposure != 0 and not driver.mute, 'controlled lamp did not light')
    apply_light_preset(scene, 'Day')
    scene.frame_set(14)
    ok(driver.mute and ld.energy == 0 and ld.exposure == 0, 'stale driver in daylight')
    remove_light_preset(scene)
    scene.frame_set(7)
    ok(not driver.mute and abs(ld.energy - power) < 1.e-5 and ld.exposure == 0, 'base power not restored')
    apply_light_preset(scene, 'Candlelight')
    scene.frame_set(16)
    remove_light_preset(scene)
    ok(not driver.mute and ld.exposure == 0, 'flicker prevented removal')
    driver.driver.expression = '7 + 0 * frame'
    scene.frame_set(8)
    apply_light_preset(scene, 'Day')
    ok(ld.energy == 7 and not driver.mute, 'preset overwrote a user driver')


@case('safe edit reopens a daylight-muted candle saved before driver stamps')
def _():
    from nengine.scene.flames import candle_flame
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    for seed in (.7, .9, 1.2):
        candle_flame(scene.collection, scene=scene, flicker=28., seed=seed)
    lamps = [o for o in scene.objects if o.get('ne_flame_part') == 'light']
    apply_light_preset(scene, 'Day')
    names = [o.name for o in lamps]
    for lamp in lamps:
        ld = lamp.data
        ok(ld.energy == 0 and own.energy_curve(ld).mute, 'initial daylight')
        del ld['ne_power_curve']
        own.stamp(ld)  # Earlier files recorded the muted value only.
    own.energy_curve(lamps[1].data).driver.expression = '17 + 0 * frame'
    lamps[2].data.exposure = 1.75
    reopen()
    remove_light_preset(bpy.context.scene)
    bpy.context.scene.frame_set(13)
    stock, edited, user = (D.objects[n].data for n in names)
    ok(stock.energy > 0 and not own.energy_curve(stock).mute and stock.get('ne_power_curve'), 'stock stayed dark')
    ok(own.energy_curve(edited).mute and edited.energy == 0, 'changed expression was enabled')
    ok(user.exposure == 1.75 and user.energy == 0, 'user exposure was lost')


@case('safe edit preserves unrelated objects in a shared lighting collection')
def _():
    from nengine.scene.lighting import apply_light_preset, remove_light_preset
    scene = bpy.context.scene
    apply_light_preset(scene, 'Calm')
    col = next(c for c in scene.collection.children if c.get('ne_light_preset'))
    mine = D.objects.new('A practical', D.lights.new('Fixture', 'POINT'))
    col.objects.link(mine)
    own.stamp(mine.data)
    copy = scene.copy()
    remove_light_preset(copy)
    ok(mine.name in scene.objects and mine.name in copy.objects, 'lost personal light in copy')
    ok(not any(c.get('ne_light_preset') for c in copy.collection.children), 'empty replacement')
    apply_light_preset(scene, 'Evening')
    ok(mine in list(col.objects), 'reused a practical as a preset light')


@case('a chosen material stays when the object gets another finish, and an edited old one stays in the file')
def _():
    obj, shelf = add('armchair'), add('bookcase')
    for o, kind, other in ((shelf, 'bookcase', {'colour': (0.5, 0.1, 0.1)}), (obj, 'armchair', {'wood': 'Oak'})):
        select(bpy.context, o)
        o.active_material_index = 0
        old = o.active_material
        if o == obj:
            old.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.5
        gone = old.name
        ok(not surface.own_choices(o), 'a choice nobody made')
        ok(bpy.ops.nengine.material(name='brass') == {'FINISHED'}, 'refused')
        ok(surface.own_choices(o) == [MATERIAL_CATALOG['brass'].label], 'the panel names another material than the picture has')
        mat = o.active_material
        ok(o == shelf or gone in D.materials, 'an edited material is lost')
        for name, value in other.items():
            setattr(settings.settings(o, kind), name, value)
        ok(o.material_slots[0].material == mat, 'replaced')
        ok(o['ne_refused'].get(kind) == settings.OWN_MATERIAL, 'no message')
    rig = add()
    body = body_of(rig)
    select(bpy.context, body)
    body.active_material_index = 2
    bpy.ops.nengine.material(name='velvet')
    rig.ne_person.shirt = (0, 1, 0)
    ok(body.material_slots[2].material['ne_material'] == 'velvet' and rig['ne_refused'].get('person') == settings.OWN_MATERIAL, 'person')
    ok(surface.own_choices(rig) == [MATERIAL_CATALOG['velvet'].label], 'the panel of the person')
    cube = D.objects['Cube']
    select(bpy.context, cube)
    cube.data.materials.clear()
    ok(bpy.ops.nengine.material(name='ember') == {'FINISHED'} and len(cube.material_slots) == 1, 'nothing for a new object')


@case('typed values may go beyond the sliders, and nothing breaks')
def _():
    rig, shelf, wide = add(), add('bookcase'), 0
    for kind, owner in (('bookcase', shelf), ('person', rig), ('walk', rig), ('idle', rig), ('look', bpy.context.scene)):
        if owner == rig:
            select(bpy.context, rig)
        if kind == 'idle':
            bpy.ops.nengine.move(kind='idle')
        for f in OPTION_TABLES[kind]:
            for value in f.hard or ():
                setattr(settings.settings(owner, kind), f.name, value)
                bpy.context.view_layer.update()
                said = owner.get('ne_refused', {}).get(kind)
                ok(abs(settings.read(owner, kind)[f.name]-value) < 1e-4 and not said, f'{kind} {f.label} {value}: {said}')
                ok(np.isfinite([x for b in rig.pose.bones for x in b.head] + list(shelf.dimensions)).all(), f.label)
                wide += value not in f.limits
            if f.hard:
                bpy.ops.nengine.reset(kind=kind, field=f.name)
    ok(wide > 20, f'only {wide} wider limits')


bpy.ops.wm.read_factory_settings()
nengine.register()
failed = 0
word = ' '.join(sys.argv[sys.argv.index('--')+2:])
CASES = [c for c in CASES if word in c[0]]
for title, run in CASES:
    bpy.ops.wm.read_factory_settings()
    try:
        run()
        print('PASS', title, flush=True)
    except Exception as error:
        failed += 1
        line = [f.lineno for f in extract_tb(error.__traceback__) if f.filename == __file__][-1]
        print('FAIL', title, '|', type(error).__name__, error, f'(line {line})', flush=True)
nengine.unregister()
print(len(CASES)-failed, 'of', len(CASES), 'passed')
assert not failed
