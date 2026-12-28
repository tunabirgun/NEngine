# SPDX-License-Identifier: GPL-3.0-or-later
"""Check copied geometry, visibility, changing instance counts and between-frame collisions."""
from pathlib import Path
import sys
from unittest.mock import patch

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import motion_checks as fixtures
from nengine.checks import motion
from nengine.checks.stage import Stage


class Borrowed:
    """A Blender object usable only during its own iterator step."""

    def __init__(self, obj, label):
        self.obj = obj
        self.label = label

    def __getattr__(self, name):
        if self.obj is None:
            raise AssertionError(f"{self.label}: instance object expired before reading {name}")
        return getattr(self.obj, name)


class Row:
    def __init__(self, row, label):
        self.row = row
        self.object = Borrowed(row.object, label)

    def __getattr__(self, name):
        return getattr(self.row, name)


def exercise(animated, offset, cache):
    scene = fixtures._fresh_scene("Instanced crossing", frame_end=3)
    wall = fixtures._make_box("Panel", (0, 0, 1), (.025, .5, 1))
    mover = fixtures._make_box("Block", (0, 0, 1), (.06, .06, .06))
    source = bpy.data.collections.new("Panel kit")
    source.objects.link(wall)
    scene.collection.objects.unlink(wall)
    placement = bpy.data.objects.new("Near", None)
    placement.instance_type = "COLLECTION"
    placement.instance_collection = source
    scene.collection.objects.link(placement)
    other = placement.copy()
    other.location.y = 3
    scene.collection.objects.link(other)
    placement.location.y = offset
    # Only the intervening pose at frame 1.25 crosses the other surface.
    target = placement if animated else mover
    for frame, x in ((1, -.2), (2, .6), (3, .6)):
        fixtures._key_loc_rot(target, frame, loc=(x, offset, 0) if animated else (x, 0, 1))
    fixtures._set_linear_interp(target)
    bpy.context.view_layer.update()
    original = motion._instance_rows
    extract = motion._extract_mesh_arrays
    reads = []
    samples = []

    def borrowed(graph, emitters=None):
        at = scene.frame_current_final
        for item in original(graph, emitters):
            if not item.is_instance:
                yield item
                continue
            label = (at, item.parent.original.name)
            samples.append(label)
            view = Row(item, label)
            try:
                yield view
            finally:
                view.object.obj = None
                view.row = None

    def record(obj):
        if isinstance(obj, Borrowed):
            reads.append(obj.label)
        return extract(obj)

    with patch.object(motion, "_instance_rows", borrowed), patch.object(motion, "_extract_mesh_arrays", record):
        report = motion.check_motion(scene, write_text=False, store_on_scene=False, use_static_cache=cache)
    verdict = report.categories['no_unintended_overlap'].decision
    print("Instance", animated, offset, cache, verdict, "mesh reads", len(reads), "rows", len(samples),
          "times", sorted(set(s for s, _ in reads))[:15], flush=True)
    assert verdict == ("fail" if offset == 0 else "pass"), report.to_dict()
    assert {p for _, p in samples} == {placement.name, other.name}
    if animated and offset == 0:
        assert any(abs(t - 1.25) < 1e-5 and p == placement.name for t, p in reads)
    if cache:
        assert sum(p == other.name for _, p in reads) == 1


def mount(scene, obj, count=1):
    kit = bpy.data.collections.new("Panel kit")
    kit.objects.link(obj)
    scene.collection.objects.unlink(obj)
    for i in range(count):
        placement = bpy.data.objects.new("Placement", None)
        placement.instance_type = "COLLECTION"
        placement.instance_collection = kit
        placement.location.y = i * 2
        scene.collection.objects.link(placement)
    bpy.context.view_layer.update()
    return kit


def placed_panels(count):
    scene = fixtures._fresh_scene("Placed panels", frame_end=3)
    panel = fixtures._make_box("Panel", (0, 0, 1), (.3, .1, .3))
    mount(scene, panel, count)
    stage = Stage(scene)
    stage.show(1)
    at = {thing.mesh.matrix.elements[14] for thing in stage.things.values() if thing.mesh.visible}
    assert at == {-2 * i for i in range(count)}, at
    scene.objects["Placement"].hide_render = True
    stage.show(2)
    assert sum(thing.mesh.visible for thing in stage.things.values()) == count - 1
    print("PASS placed panels", count, flush=True)


def shared_panel(mode, target_x):
    """Neither placement generates geometry. The first copy can be absent until frame 2."""
    scene = fixtures._fresh_scene("Two placements", frame_end=3)
    fixtures._make_box("Block", (target_x, 0, 1), (.08, .1, .12))
    panel = fixtures._make_box("Panel", (0, 0, 1), (.35, .35, .35))
    mount(scene, panel)
    left = scene.objects["Placement"]
    outer = mount(scene, left)
    right = left.copy()
    right.location.x = 1
    if mode != "alone":
        outer.objects.link(right)
    if mode in {"alone", "sibling"}:
        left.hide_viewport = True
    for frame in (1, 2):
        left.hide_render = frame == 1 or mode == "hidden"
        right.hide_render = mode != "sibling" and not left.hide_render
        for side in (left, right):
            side.keyframe_insert("hide_render", frame=frame)
            if mode in {"viewport", "unavailable"}:
                side.hide_viewport = side.hide_render or (mode == "unavailable" and side == left)
                side.keyframe_insert("hide_viewport", frame=frame)

    scene.frame_set(1)
    bpy.context.view_layer.update()
    result = motion.check_motion(scene, write_text=False, store_on_scene=False)
    check = result.categories["no_unintended_overlap"]
    if mode in {"unavailable", "alone", "sibling"}:
        assert "UNEVALUATED_OBJECT" in fixtures._incomplete_codes(result)
        assert check.decision == "incomplete"
        print("PASS incomplete when the second pose is visible only for render", mode, flush=True)
        return
    expected = (None, (1, 3)) if mode == "hidden" else ((2, 3), (1, 1.5))
    span = expected[target_x]
    assert not fixtures._incomplete_codes(result)
    assert check.decision == ("fail" if span else "pass")
    assert [(f.start_frame, f.end_frame) for f in check.findings] == ([span] if span else [])
    stage = Stage(scene)
    for frame in (1, 2, 3, 1):
        stage.show(frame)
        xs = [p.mesh.matrix.elements[12] for p in stage.things.values() if p.mesh.visible and p.mesh.name == panel.name]
        assert xs == [int(frame == 1 or mode == "hidden")], (mode, frame, xs)
    print("PASS shared panel", mode, target_x, span, flush=True)


def check_mounts(scene, kit, emitter, prototype, case, target_x):
    """Put the same emitter under independent mounts and compare each drawn position."""
    def place(parent, group, x=0):
        obj = bpy.data.objects.new("Holder", None)
        obj.instance_type = "COLLECTION"
        obj.instance_collection = group
        obj.location.x = x
        parent.objects.link(obj)
        return obj

    inside = bpy.data.collections.new("Inside")
    left = place(kit, inside)
    if case == "plain":
        # An adjacent generator does not own this ordinary model.
        emitter.location.x = 1
        post = fixtures._make_box("Post", (0, 0, 1), (.33, .33, .33))
        inside.objects.link(post)
        scene.collection.objects.unlink(post)
        expected = ([0, 1], [0, 1])
    else:
        inside.objects.link(emitter)
        kit.objects.unlink(emitter)
        left.hide_render = True
        expected = ([1], [1])
        if case == "equal_depth":
            # The hidden scatter and the visible direct placement have equal
            # path lengths. No other scatter operation is enabled for render.
            outer = bpy.data.collections.new("Outer")
            place(kit, outer, 1).location.z = 1
            for _ in range(2):
                branch = bpy.data.collections.new("Branch")
                place(outer, branch)
                outer = branch
            outer.objects.link(prototype)
        else:
            right = place(kit, inside, 1)
            if case == "swap_mounts":
                expected = ([1], [0])
                for frame in (1, 2):
                    left.hide_render = frame == 1
                    right.hide_render = frame == 2
                    for item in (left, right):
                        item.keyframe_insert("hide_render", frame=frame)
    scene.frame_set(1)
    bpy.context.view_layer.update()
    report = motion.check_motion(scene, write_text=False, store_on_scene=False)
    hit = any(target_x in positions for positions in expected)
    assert report.categories["no_unintended_overlap"].decision == ("fail" if hit else "pass")
    assert not fixtures._incomplete_codes(report)
    stage = Stage(scene)
    for frame in (1, 2, 1):
        stage.show(frame)
        active = sorted(p.mesh.matrix.elements[12] for p in stage.things.values()
                        if p.mesh.visible and p.mesh.name in {"Post", prototype.name})
        assert active == expected[frame - 1], (case, frame, active)
    print("PASS collection mounts", case, target_x, hit, flush=True)


def generated_panel(offset, *, source="cube", nested=False, change="", hidden="", filtered=False,
                    actor=False, twin=False, target_x=0, deep=False):
    """The procedural panel intersects the block while the emitter mesh stays 3 m away."""
    scene = fixtures._fresh_scene("Procedural panel", frame_end=3)
    if source == "curve":
        line = bpy.data.curves.new("Guide", "CURVE")
        line.dimensions = "3D"
        segment = line.splines.new("POLY")
        segment.points.add(1)
        for point, y in zip(segment.points, (-1, 1)):
            point.co = (3, y, 1, 1)
        emitter = bpy.data.objects.new("Emitter", line)
        scene.collection.objects.link(emitter)
    else:
        emitter = fixtures._make_box("Emitter", (0, 0, 0), (.15, .12, .1), pivot_offset=(3, 0, 1))
    if actor:
        fixtures._build_standing_person(scene, Path(sys.argv[-1]))
    else:
        fixtures._make_box("Block", (target_x, 0, 1), (.08, .1, .12))
    tree = bpy.data.node_groups.new("Add panel", "GeometryNodeTree")
    for direction in ("INPUT", "OUTPUT"):
        tree.interface.new_socket(name="Geometry", in_out=direction, socket_type="NodeSocketGeometry")
    group_in = tree.nodes.new("NodeGroupInput")
    group_out = tree.nodes.new("NodeGroupOutput")
    if source == "cube":
        panel = tree.nodes.new("GeometryNodeMeshCube")
        panel.inputs["Size"].default_value = (.12, .5, .5)
        shape = panel.outputs["Mesh"]
    else:
        prototype = fixtures._make_box("Prototype", (0, 0, 0), (.35, .35, .35))
        scene.collection.objects.unlink(prototype)
        prototype.hide_render = hidden == "prototype"
        model = tree.nodes.new("GeometryNodeObjectInfo")
        model.inputs["Object"].default_value = prototype
        model.inputs["As Instance"].default_value = True
        shape = model.outputs["Geometry"]
    points = tree.nodes.new("GeometryNodeMeshLine")
    points.inputs["Count"].default_value = 1
    points.inputs["Start Location"].default_value = (offset, 0, 1)
    instance = tree.nodes.new("GeometryNodeInstanceOnPoints")
    join = tree.nodes.new("GeometryNodeJoinGeometry")
    link = tree.links.new
    link(points.outputs["Mesh"], instance.inputs["Points"])
    link(shape, instance.inputs["Instance"])
    link(group_in.outputs["Geometry"], join.inputs["Geometry"])
    if change != "unused":
        link(instance.outputs["Instances"], join.inputs["Geometry"])
    link(join.outputs["Geometry"], group_out.inputs["Geometry"])
    emitter.modifiers.new("Add panel", "NODES").node_group = tree
    emitter.hide_render = hidden == "emitter"
    if nested:
        kit = mount(scene, emitter)
        if change in {"plain", "shared", "swap_mounts", "equal_depth"}:
            return check_mounts(scene, kit, emitter, prototype, change, target_x)
        if twin:
            sibling = emitter.copy()
            sibling.name = "Other emitter"
            sibling.location.x = 1
            sibling.hide_render = not emitter.hide_render and hidden not in {"mount", "ignore"}
            kit.objects.link(sibling)
            if deep:
                inside = bpy.data.collections.new("Inside")
                inside.objects.link(emitter)
                kit.objects.unlink(emitter)
                holder = bpy.data.objects.new("Inner placement", None)
                holder.instance_type = "COLLECTION"
                holder.instance_collection = inside
                holder.hide_render = hidden == "mount"
                kit.objects.link(holder)
            if change == "swap":
                for frame in (1, 2):
                    emitter.hide_render = frame == 1
                    sibling.hide_render = frame == 2
                    for item in (emitter, sibling):
                        item.keyframe_insert("hide_render", frame=frame)
        if source == "member":
            child = bpy.data.collections.new("Hidden source")
            kit.children.link(child)
            child.objects.link(prototype)
            child.hide_render = True
            prototype.location.x = .9
    if change in {"late", "second"}:
        if change == "second":
            points.inputs["Start Location"].default_value = (offset, .9, 1)
            points.inputs["Offset"].default_value = (0, -.9, 0)
            field, values = points.inputs["Count"], (1, 2)
        else:
            field, values = instance.inputs["Selection"], (False, True)
        for frame, value in enumerate(values, 1):
            field.default_value = value
            field.keyframe_insert("default_value", frame=frame)
    if change == "cross":
        field = points.inputs["Start Location"]
        for frame, x in enumerate((-.4, 1.2, 1.2), 1):
            field.default_value = (x, offset, 1)
            field.keyframe_insert("default_value", frame=frame)
        fixtures._set_linear_interp(tree)
    bpy.context.view_layer.update()
    if change in {"late", "second"}:
        counts = []
        for frame in (1, 2):
            scene.frame_set(frame)
            graph = bpy.context.evaluated_depsgraph_get()
            counts.append(sum(1 for row in graph.object_instances if row.is_instance and row.object.original == prototype))
        expected = [0, 1] if change == "late" else [1, 2]
        assert counts == [n * (2 if twin else 1) for n in expected], counts
    report = motion.check_motion(scene, write_text=False, store_on_scene=False, objects=["Block"] if filtered else None,
                                 ignore_objects=[emitter.name] if hidden == "ignore" else ())
    verdict = report.categories["no_unintended_overlap"].decision
    hit = offset == 0 and not filtered and hidden != "emitter" and change != "unused"
    if twin:
        hit = change == "swap" or target_x == int(hidden in {"emitter", "mount", "ignore"})
    assert verdict == ("fail" if hit else "pass"), report.to_dict()
    if hit and actor:
        assert "BODY_THROUGH_THING" in fixtures._codes(report)
    if source != "cube" and not actor:
        stage = Stage(scene)
        stage.show(1.25 if change == "cross" else 2)
        placed = [part for part in stage.things.values() if part.mesh.visible and part.mesh.name == prototype.name]
        if twin:
            # Ignoring an emitter affects the audit only. Stage still draws both.
            expected = [0, 1] if hidden == "ignore" else [int(hidden in {"emitter", "mount"})]
            assert sorted(item.mesh.matrix.elements[12] for item in placed) == expected
            if change == "swap":
                stage.show(1)
                first = [p for p in stage.things.values() if p.mesh.visible and p.mesh.name == prototype.name]
                assert len(first) == 1 and first[0].mesh.matrix.elements[12] == 1
            assert not fixtures._incomplete_codes(report)
        else:
            assert len(placed) == (0 if hidden == "emitter" or change == "unused" else 1 + (change == "second"))
    print("PASS generated panel", source, change, nested, offset, hidden, filtered, actor, deep, target_x, verdict, flush=True)


def particles(nested, crossing):
    """The first particle is born at frame 2. Measure its real centre after Blender rotates it."""
    scene = fixtures._fresh_scene("Particle birth", frame_end=4)
    emitter = fixtures._make_box("Emitter", (0, 0, 1), (.03, .03, .03))
    target = fixtures._make_box("Block", (2, 0, 1), (.05, .04, .03))
    prototype = fixtures._make_box("Model", (0, 0, 0), (.3, .3, .3), pivot_offset=(.45, 0, 0))
    scene.collection.objects.unlink(prototype)
    bpy.context.view_layer.objects.active = emitter
    emitter.select_set(True)
    assert bpy.ops.object.particle_system_add() == {"FINISHED"}
    settings = emitter.particle_systems[0].settings
    settings.count = 1
    settings.frame_start = settings.frame_end = 2
    settings.lifetime = 100
    settings.physics_type = "NO"
    settings.render_type = "OBJECT"
    settings.instance_object = prototype
    settings.particle_size = 1
    settings.display_method = "RENDER"
    if nested:
        mount(scene, emitter)
    for frame in (1, 3):
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        centres = []
        for row in graph.object_instances:
            if row.is_instance and row.object.original == prototype:
                points = [row.matrix_world @ v.co for v in row.object.data.vertices]
                centres.append(tuple(sum(p[i] for p in points) / len(points) for i in range(3)))
        assert len(centres) == int(frame == 3)
    if crossing:
        target.location = centres[0]
    bpy.context.view_layer.update()
    result = motion.check_motion(scene, write_text=False, store_on_scene=False)
    assert result.categories["no_unintended_overlap"].decision == ("fail" if crossing else "pass")
    print("PASS particle birth", nested, crossing, flush=True)


for sample in ((False, 0, True), (True, 0, True), (True, 0, False), (True, 1, True)):
    exercise(*sample)
for location in (0, .32, -.32):
    generated_panel(location)
for number in (1, 2, 4):
    placed_panels(number)
for location in (0, .9):
    for mode in ("late", "second", "cross"):
        generated_panel(location, source="object", nested=True, change=mode)
    generated_panel(location, source="curve", nested=True)
    generated_panel(location, source="member", nested=True)
    generated_panel(location, source="object", nested=True, change="late", actor=True)
generated_panel(0, source="object", change="late")
generated_panel(0, source="object", change="second")
generated_panel(0, source="object", nested=True, change="late", filtered=True)
generated_panel(0, source="object", nested=True, hidden="emitter")
generated_panel(0, source="object", nested=True, hidden="prototype")
generated_panel(0, source="member", nested=True, change="unused")
for change in ("", "late"):
    for hidden in ("", "emitter"):
        for target_x in (0, 1):
            generated_panel(0, source="object", nested=True, twin=True, change=change, hidden=hidden, target_x=target_x)
for change, hidden in (("", ""), ("", "emitter"), ("", "mount"), ("late", "mount"), ("", "ignore"), ("swap", "")):
    for target_x in (0, 1):
        generated_panel(0, source="object", nested=True, twin=True, deep=True,
                        change=change, hidden=hidden, target_x=target_x)
for mode in ("hidden", "swap", "viewport"):
    for target_x in (0, 1):
        shared_panel(mode, target_x)
for mode in ("unavailable", "alone", "sibling"):
    shared_panel(mode, 0)
for mode in ("plain", "shared", "swap_mounts", "equal_depth"):
    for target_x in (0, 1):
        generated_panel(0, source="object", nested=True, change=mode, target_x=target_x)
if hasattr(bpy.types, "ParticleSystem"):
    for placed in (False, True):
        for inside in (False, True):
            particles(placed, inside)
