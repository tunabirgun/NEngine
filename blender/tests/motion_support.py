# SPDX-License-Identifier: MIT
"""Known-answer contact coverage checks. Run in a clean background session."""
from pathlib import Path
import sys
import traceback

import bpy
sys.path.insert(0,str(Path(__file__).resolve().parent))
import motion_checks as tests
from nengine.checks.motion import check_motion, SupportContactSpec

out=Path(sys.argv[sys.argv.index('--')+1])
category='contact_and_support'
fresh=tests._fresh_scene
key=tests._key_loc_rot


def inspect(scene, **opts):
    return check_motion(scene,write_text=False,store_on_scene=False,**opts)


def floating():
    for n,begin,lift in ((1,1,.15),(9,1,.15),(46,21,.15),(64,14,.015)):
        scene=fresh('Lift',frame_end=n)
        person,_=tests._build_standing_person(scene,out)
        for f in sorted({1,max(1,begin-1),begin,n}):
            key(person,f,loc=(0,0,lift if f>=begin else 0))
        tests._set_linear_interp(person)
        report=inspect(scene)
        assert not report.passed and report.blocks_completion,(n,report.status)
        assert 'NO_PLANTED_CONTACT' in tests._incomplete_codes(report), (n,tests._incomplete_codes(report))
        lifted=inspect(scene,foot_config={'airborne_windows':{'Person':[(max(1,begin-1),n)]}})
        assert lifted.categories[category].decision=='pass', (n,lifted.categories[category].to_dict())
        other=inspect(scene,foot_config={'airborne_windows':{'Other':[(1,n)]}})
        assert 'NO_PLANTED_CONTACT' in tests._incomplete_codes(other)
        print('Checked lift',n,begin,lift,flush=True)


def supports():
    for hide in ('always','middle','outside','none','extends_before','extends_after'):
        scene=fresh('Supported prop',frame_end=6)
        tests._make_box('Package',(0,0,.15),(.1,.1,.1))
        stand=tests._make_box('Table',(0,0,.05),(.3,.3,.1))
        for f in range(1,7):
            stand.hide_render=hide=='always' or (hide=='middle' and f in (3,4))
            stand.keyframe_insert('hide_render',frame=f)
        start,end=(20,25) if hide=='outside' else (1,6)
        if hide=='extends_before':
            start=0
        if hide=='extends_after':
            end=7
        spec=SupportContactSpec('support','Package','Table',start_frame=start,end_frame=end)
        report=inspect(scene,support_contacts=[spec])
        if hide=='none':
            assert report.passed,report.to_dict()
        else:
            assert 'UNMEASURED_SUPPORT' in tests._incomplete_codes(report), (hide,report.status)
            assert report.blocks_completion
        print('Visibility',hide,report.status,flush=True)


def collections():
    """A support counts only if at least one complete collection path renders."""
    for where in ('visible','own_hidden','ancestor_hidden','ancestor_excluded','included_child','alternate','animated'):
        scene=fresh('Collection support',frame_end=6)
        tests._make_box('Package',(0,0,.15),(.1,.1,.1))
        table=tests._make_box('Table',(0,0,.05),(.3,.3,.1))
        top=bpy.data.collections.new('Furniture')
        nested=bpy.data.collections.new('Table and chairs')
        scene.collection.children.link(top)
        top.children.link(nested)
        nested.objects.link(table)
        scene.collection.objects.unlink(table)
        if where=='own_hidden':
            nested.hide_render=True
        if where in ('ancestor_hidden','alternate','animated'):
            top.hide_render=True
        if where in ('ancestor_excluded','included_child'):
            parent = bpy.context.view_layer.layer_collection.children[top.name]
            parent.exclude=True
            if where == 'included_child':
                parent.children[nested.name].exclude = False
        if where in ('alternate','animated'):
            scene.collection.objects.link(table)
        if where=='animated':
            for f,hidden in ((1,False),(3,True),(5,False)):
                table.hide_render=hidden
                table.keyframe_insert('hide_render',frame=f)
        bpy.context.view_layer.update()
        spec=SupportContactSpec('support','Package','Table',start_frame=1,end_frame=6)
        report=inspect(scene,support_contacts=[spec])
        print('Collection',where,report.status,report.categories[category].metrics.get('contacts'),flush=True)
        contact, = report.categories[category].metrics['contacts']
        expected = 11 if where in ('visible', 'alternate', 'included_child') else (7 if where == 'animated' else 0)
        assert (contact['samples'], contact['unavailable']) == (expected, 11 - expected), (where, contact)
        if where in ('visible','alternate','included_child'):
            assert report.passed,report.to_dict()
        else:
            assert not report.passed and report.blocks_completion,where
            assert 'UNMEASURED_SUPPORT' in tests._incomplete_codes(report), (where,tests._incomplete_codes(report))


def graph_visibility():
    for mode in ('normal', 'body_off', 'both_off', 'rig_collection_hidden', 'rig_no_render'):
        scene = fresh('Person coverage', frame_end=12)
        actor, _ = tests._build_standing_person(scene, out)
        body = next(o for o in actor.children if o.type == 'MESH')
        for f, x, z in ((1, 0, 0), (6, 0, 0), (7, .5, .3), (12, .5, .3)):
            key(actor, f, loc=(x, 0, z))
        if mode in ('body_off', 'both_off'):
            body.hide_viewport = True
        if mode == 'both_off':
            actor.hide_viewport = True
        if mode == 'rig_collection_hidden':
            group = bpy.data.collections.new('Controls')
            scene.collection.children.link(group)
            for c in list(actor.users_collection):
                c.objects.unlink(actor)
            group.objects.link(actor)
            group.hide_render = True
        if mode == 'rig_no_render':
            actor.hide_render = True
        bpy.context.view_layer.update()
        report = inspect(scene)
        codes = tests._incomplete_codes(report)
        print('Coverage', mode, report.status, sorted(codes), sorted(tests._codes(report)), flush=True)
        assert report.blocks_completion, mode
        if mode in ('both_off', 'body_off'):
            assert 'UNEVALUATED_OBJECT' in codes, (mode, codes)
        else:
            assert report.categories['continuity'].decision == 'fail', (mode, codes)
    scene = fresh('Prop coverage', frame_end=6)
    tests._make_box('Wall', (0, 0, 1), (.05, 1, 1))
    prop = tests._make_box('Box', (-.5, 0, 1), (.2, .2, .2))
    key(prop, 1, loc=(-.5, 0, 1))
    key(prop, 6, loc=(.5, 0, 1))
    prop.hide_viewport = True
    bpy.context.view_layer.update()
    report = inspect(scene)
    assert report.blocks_completion and 'UNEVALUATED_OBJECT' in tests._incomplete_codes(report)


def instances():
    for where in ('visible', 'nested_hidden', 'source_excluded', 'parent_hidden', 'near_first', 'near_last',
                  'both_away', 'late_parent', 'viewport_mesh', 'viewport_child', 'viewport_parent', 'eye', 'layer_eye',
                  'viewport_late_mesh', 'viewport_late_parent', 'viewport_late_nested', 'nested_late', 'nested_gone'):
        scene = fresh('Instanced wall', frame_end=6)
        wall = tests._make_box('Wall', (0, 0, 1), (.05, 1, 1))
        mover = tests._make_box('Mover', (-.5, 0, 1), (.2, .2, .2))
        for frame, x in ((1, -.5), (6, .5)):
            key(mover, frame, loc=(x, 0, 1))
        tests._set_linear_interp(mover)
        group, child = [bpy.data.collections.new(n) for n in ('Kit', 'Wall source')]
        group.children.link(child)
        child.objects.link(wall)
        scene.collection.objects.unlink(wall)
        instancer = bpy.data.objects.new('Hall', None)
        instancer.instance_type = 'COLLECTION'
        instancer.instance_collection = group
        scene.collection.objects.link(instancer)
        if where == 'nested_hidden':
            child.hide_render = True
        if where == 'source_excluded':
            scene.collection.children.link(group)
            bpy.context.view_layer.layer_collection.children[group.name].exclude = True
        if where == 'parent_hidden':
            instancer.hide_render = True
        if where == 'late_parent':
            for f, hidden in ((1, True), (2, False)):
                instancer.hide_render = hidden
                instancer.keyframe_insert('hide_render', frame=f)
        if 'nested' in where and where != 'nested_hidden':
            mount = bpy.data.collections.new('Outer kit')
            sub = bpy.data.objects.new('Inner', None)
            sub.instance_type = 'COLLECTION'
            sub.instance_collection = group
            mount.objects.link(sub)
            instancer.instance_collection = mount
            if where in ('nested_late', 'nested_gone'):
                for f, hidden in ((1, where == 'nested_late'), (2, where != 'nested_late')):
                    sub.hide_render = hidden
                    sub.keyframe_insert('hide_render', frame=f)
        if where.startswith('viewport_late'):
            item = wall if where.endswith('mesh') else instancer if where.endswith('parent') else sub
            for f, hidden in ((1, False), (2, True)):
                item.hide_viewport = hidden
                item.keyframe_insert('hide_viewport', frame=f)
        if where == 'viewport_mesh':
            wall.hide_viewport = True
        if where == 'viewport_child':
            child.hide_viewport = True
        if where == 'viewport_parent':
            instancer.hide_viewport = True
        if where == 'eye':
            instancer.hide_set(True)
        if where == 'layer_eye':
            mounted = bpy.data.collections.new('Placed walls')
            scene.collection.children.link(mounted)
            mounted.objects.link(instancer)
            scene.collection.objects.unlink(instancer)
            bpy.context.view_layer.layer_collection.children[mounted.name].hide_viewport = True
        if where in ('near_first', 'near_last', 'both_away'):
            twin = instancer.copy()
            scene.collection.objects.link(twin)
            instancer.location.x = 0 if where == 'near_first' else -3
            twin.location.x = 0 if where == 'near_last' else 3
        bpy.context.view_layer.update()
        report = inspect(scene)
        expected = 'pass' if where in ('nested_hidden', 'parent_hidden', 'both_away', 'nested_gone') else 'fail'
        decision = report.categories['no_unintended_overlap'].decision
        print('Instanced', where, decision, flush=True)
        if where == 'eye':
            assert decision == 'incomplete' and report.blocks_completion
            assert 'UNEVALUATED_OBJECT' in tests._incomplete_codes(report)
            limited = inspect(scene, objects=[mover.name])
            assert limited.passed, limited.to_dict()
            instancer.hide_set(False)
            bpy.context.view_layer.update()
            assert inspect(scene).categories['no_unintended_overlap'].decision == 'fail'
        elif where.startswith('viewport_'):
            assert report.blocks_completion and 'UNEVALUATED_OBJECT' in tests._incomplete_codes(report), where
        else:
            assert decision == expected, (where, decision, expected)


def viewport_mesh():
    for mode in ('visible', 'eye', 'keyed_off', 'child', 'collection', 'modifier', 'render_only'):
        scene = fresh('Viewport geometry', frame_end=6)
        tests._make_box('Wall', (0, 0, 1), (.05, 1, 1))
        mover = tests._make_box('Mover', (-.5, 0, 1), (.2, .2, .2))
        shift = mover.modifiers.new('Travel', 'DISPLACE')
        shift.direction = 'X'
        shift.mid_level = 0.
        for f, value in ((1, 0.), (6, 1.)):
            shift.strength = value
            shift.keyframe_insert('strength', frame=f)
        if mode == 'eye':
            mover.hide_set(True)
        if mode == 'keyed_off':
            for f, disabled in ((1, False), (2, True), (6, True)):
                mover.hide_viewport = disabled
                mover.keyframe_insert('hide_viewport', frame=f)
        if mode in ('child', 'collection'):
            tests._make_box('Child', (5, 0, 1), (.1, .1, .1)).parent = mover
            if mode == 'child':
                mover.hide_viewport = True
            else:
                col = bpy.data.collections.new('Hidden furniture')
                scene.collection.children.link(col)
                col.objects.link(mover)
                scene.collection.objects.unlink(mover)
                col.hide_viewport = True
        if mode == 'modifier':
            shift.show_viewport = False
        if mode == 'render_only':
            shift.show_render = False
        bpy.context.view_layer.update()
        result = inspect(scene)
        print('Viewport', mode, result.status, sorted(tests._incomplete_codes(result)), flush=True)
        assert result.blocks_completion, mode
        if mode in ('visible', 'eye'):
            assert result.categories['no_unintended_overlap'].decision == 'fail'
        else:
            assert 'UNEVALUATED_OBJECT' in tests._incomplete_codes(result), mode


def floor_labels():
    for name in ('Background', 'Zaisu Floor Chair', 'Cast-Iron Street Lamp', 'Floor.001', 'West stairs',
                 'Paving', 'Renamed dais', 'Unselected floor', 'Instanced floor', 'Parquet Floor Bay',
                 'Ground Plane', 'Floor slab', 'Terrain mesh', 'Elevated parquet'):
        scene = fresh('Ground identification', frame_end=6)
        raised = name == 'Elevated parquet'
        tests._build_standing_person(scene, out, location=(0, 0, .4 if raised else 0))
        obj = tests._make_box(name, (0, 0, .35) if raised else (3, 0, -.05), (1, 1, .1))
        obj.hide_render = name == 'Zaisu Floor Chair'
        opts = {}
        if name == 'Renamed dais':
            obj['ne_kind'] = 'arch_floor_bay'
        elif name in ('Parquet Floor Bay', 'Elevated parquet'):
            obj['ne_kind'] = 'parquet'
        elif name == 'Unselected floor':
            crate = tests._make_box('Crate', (-3, 0, .2), (.4, .4, .4))
            opts['objects'] = [crate.name]
        elif name == 'Instanced floor':
            src = bpy.data.collections.new('Source')
            src.objects.link(obj)
            scene.collection.objects.unlink(obj)
            root = bpy.data.objects.new('Floor kit', None)
            root.instance_type = 'COLLECTION'
            root.instance_collection = src
            root.hide_render = True
            scene.collection.objects.link(root)
        bpy.context.view_layer.update()
        result = inspect(scene, **opts)
        decision = result.categories[category].decision
        print('Ground identification', name, decision, flush=True)
        if name in ('Background', 'Zaisu Floor Chair', 'Cast-Iron Street Lamp', 'Unselected floor', 'Elevated parquet'):
            assert decision == 'pass', name
        else:
            assert 'NO_PLANTED_CONTACT' in tests._incomplete_codes(result), name


def floors():
    for mode in ('default', 'underfoot', 'beside', 'explicit', 'moves', 'hidden', 'moving_underfoot',
                 'vanishes', 'lowered', 'split', 'callable', 'no_hit'):
        scene = fresh('Support footprint', frame_end=32)
        tests._build_standing_person(scene, out)
        opts = {}
        if mode in ('callable', 'no_hit'):
            opts['foot_config'] = {'ground': (lambda x, z: None) if mode == 'no_hit' else (lambda x, z: 0.)}
        elif mode != 'default':
            x = 3. if mode in ('beside', 'explicit') else 0.
            floor = tests._make_box('Floor', (x, 0, -.05), (2, 2, .1))
            if mode == 'explicit':
                opts['foot_config'] = {'ground': floor}
            if mode == 'split':
                tests._make_box('Floor extension', (3., 0, -.05), (2, 2, .1))
            if mode == 'lowered':
                key(floor, 1, loc=(0, 0, -.05))
                key(floor, 8, loc=(0, 0, -.14))
                tests._set_linear_interp(floor)
            if mode == 'hidden':
                floor.hide_render = True
            if mode == 'vanishes':
                for f, disabled in ((1, False), (8, True)):
                    floor.hide_render = disabled
                    floor.keyframe_insert('hide_render', frame=f)
            if mode in ('moves', 'moving_underfoot'):
                key(floor, 1, loc=(0, 0, -.05))
                key(floor, 8, loc=(3. if mode == 'moves' else .01, 0, -.05))
                tests._set_linear_interp(floor)
        bpy.context.view_layer.update()
        report = inspect(scene, **opts)
        decision = report.categories[category].decision
        codes = tests._incomplete_codes(report)
        print('Footprint', mode, decision, sorted(codes), flush=True)
        if mode in ('default', 'underfoot', 'moving_underfoot', 'split', 'callable'):
            assert decision == 'pass', (mode, decision, codes)
        else:
            assert report.blocks_completion and 'NO_PLANTED_CONTACT' in codes, (mode, decision, codes)


def alternative():
    scene=fresh('Measured support',frame_end=8)
    actor,_=tests._build_standing_person(scene,out,location=(0,0,.15))
    tests._make_box('Platform',(0,0,.075),(1,1,.15))
    support=SupportContactSpec('foot_support',actor.name,'Platform',max_gap_m=.009)
    report=inspect(scene,support_contacts=[support],foot_config={'ground':lambda x,z,h:0})
    metrics=report.categories[category].metrics['contacts'][0]
    assert metrics['samples'] and report.categories[category].decision=='pass',report.categories[category].to_dict()


def limited():
    scene=fresh('Support depth',frame_end=4)
    tests._make_box('Package',(0,0,.148),(.1,.1,.1))
    tests._make_box('Table',(0,0,.05),(.3,.3,.1))
    for limit in (.001,.003,.004):
        rule=SupportContactSpec('support','Package','Table',max_penetration_m=limit)
        report=inspect(scene,support_contacts=[rule])
        assert ('SUPPORT_PENETRATION' in tests._codes(report)) == (limit<.002), (limit,report.status)


def riding_load():
    for fault in ('none', 'creep', 'spin', 'scaled', 'scaled_stable'):
        scene = fresh('Trolley', frame_end=8)
        deck = tests._make_box('Deck', (0, 0, .05), (.52, .36, .1))
        load = tests._make_box('Case', (0, 0, .15), (.14, .10, .1))
        if fault in ('scaled', 'scaled_stable'):
            deck.scale.x = 3
        for f in range(1, 9):
            yaw = f * .025
            dx = .0003 * (f - 1) if fault in ('creep', 'scaled') else 0
            x = f * .01
            key(deck, f, (x, 0, .05), (0, 0, yaw))
            key(load, f, (x + dx, 0, .15), (0, 0, yaw + (.01 * f if fault == 'spin' else 0)))
        rule = SupportContactSpec('support', 'Case', 'Deck', max_slip_m=.001)
        report = inspect(scene, support_contacts=[rule])
        stable = fault in ('none', 'scaled_stable')
        assert ('CONTACT_SLIP' in tests._codes(report)) == (not stable), (fault, report.to_dict())
        if stable:
            assert report.passed, report.to_dict()


def long_glide():
    scene=fresh('Mid-walk suspension',frame_end=1)
    actor,_,_=tests._build_walk_person(scene,out,distance=1.4)
    for f,z in ((1,0),(58,0),(59,.015),(99,.015),(100,0),(scene.frame_end,0)):
        key(actor,f,loc=(0,0,z))
    tests._set_linear_interp(actor)
    report=inspect(scene)
    assert 'NO_PLANTED_CONTACT' in tests._incomplete_codes(report)
    assert not report.passed and report.blocks_completion


failed=[]
requested=set(sys.argv[sys.argv.index('--')+2:])
for case in (floating, supports, collections, graph_visibility, instances, viewport_mesh, floor_labels, floors,
             alternative, limited, riding_load, long_glide):
    if requested and case.__name__ not in requested:
        continue
    try:
        case()
        print('PASS',case.__name__,flush=True)
    except Exception as error:
        traceback.print_exc()
        print('FAIL',case.__name__,str(error)[:190],flush=True)
        failed.append(case.__name__)
assert not failed,failed
