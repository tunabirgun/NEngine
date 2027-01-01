"""Render a NoeticEngine studio fixture and its geometry mask in Blender."""

import argparse
import array
import base64
import struct
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from time import perf_counter_ns

import bpy
from mathutils import Euler, Matrix, Vector


WIDTH, HEIGHT = 640, 400
Y_UP_TO_Z_UP = Matrix.Rotation(math.pi / 2, 4, "X")


def vector(values):
    if len(values) != 3 or not all(map(math.isfinite, values)):
        raise ValueError("Expected three finite components")
    return Vector(values)


def new_object(scene, data):
    obj = bpy.data.objects.new(data.name, data)
    scene.collection.objects.link(obj)
    return obj


def glass_nodes(tree, material):
    optical = material["glass"]
    if material["roughness"] > 0.025 or material.get("opacity", 1) != 1:
        raise ValueError("The optical reference requires fully covered polished glass")
    output = tree.nodes.get("Material Output")
    glass = tree.nodes.new("ShaderNodeBsdfGlass")
    glass.inputs["Color"].default_value = (1, 1, 1, 1)
    glass.inputs["Roughness"].default_value = 0
    glass.inputs["IOR"].default_value = optical["ior"]
    tree.links.new(glass.outputs[0], output.inputs["Surface"])
    # Volume Absorption uses (1 - color) * density for each channel.
    sigma = [-math.log(max(c, 1e-8)) / optical["distance"] for c in material["color"]]
    density = max(1.0, *sigma)
    absorb = tree.nodes.new("ShaderNodeVolumeAbsorption")
    absorb.inputs["Density"].default_value = density
    absorb.inputs["Color"].default_value = (*[1 - s / density for s in sigma], 1)
    tree.links.new(absorb.outputs[0], output.inputs["Volume"])


def add_mesh(scene, entry):
    shape = entry["mesh"]
    vertices = [vector(point) for point in shape["positions"]]
    faces = shape["triangles"]
    if not faces or any(
        len(face) != 3 or len(set(face)) != 3
        or any(type(i) is not int or not 0 <= i < len(vertices) for i in face)
        for face in faces
    ):
        raise ValueError("Invalid triangle indices")
    mesh = bpy.data.meshes.new(entry["name"])
    mesh.from_pydata(vertices, [], faces, shade_flat=not entry["smooth"])
    if mesh.validate():
        raise ValueError("Blender had to repair mesh geometry")
    if entry["smooth"]:
        mesh.shade_smooth()
    obj = new_object(scene, mesh)
    transform = entry["transform"]
    rotation = Euler(tuple(map(math.radians, vector(transform["rotation"]))), "XYZ")
    obj.matrix_world = Y_UP_TO_Z_UP @ Matrix.LocRotScale(
        vector(transform["position"]), rotation, vector(transform["scale"])
    )

    material = entry["material"]
    mat = bpy.data.materials.new(entry["name"])
    if not mat.node_tree:
        mat.use_nodes = True
    inputs = mat.node_tree.nodes["Principled BSDF"].inputs
    rgba = (*vector(material["color"]), 1)
    inputs["Base Color"].default_value = rgba
    inputs["Roughness"].default_value = material["roughness"]
    inputs["Metallic"].default_value = material["metallic"]
    inputs["Emission Color"].default_value = rgba
    inputs["Emission Strength"].default_value = material["emission"]
    if material.get("glass"):
        obj.visible_shadow = entry.get("cast_shadow", True)
        glass_nodes(mat.node_tree, material)
    mesh.materials.append(mat)


def add_camera(scene, camera):
    yaw, pitch = camera["yaw"], camera["pitch"]
    back = Vector((math.cos(pitch) * math.sin(yaw), math.sin(pitch),
                   math.cos(pitch) * math.cos(yaw)))
    eye = vector(camera["target"]) + camera["distance"] * back
    data = bpy.data.cameras.new("Camera")
    data.sensor_fit = "VERTICAL"
    half_tangent = math.tan(math.radians(camera["fov"]) / 2)
    data.lens = data.sensor_height / (2 * half_tangent)
    data.clip_start, data.clip_end = 0.01, 10000
    scene.camera = obj = new_object(scene, data)
    obj.location = Y_UP_TO_Z_UP @ eye
    obj.rotation_euler = (Y_UP_TO_Z_UP @ -back).to_track_quat("-Z", "Y").to_euler()
    frame = data.view_frame(scene=scene)
    expected = half_tangent * WIDTH / HEIGHT, half_tangent
    for axis, extent in enumerate(expected):
        if not all(math.isclose(abs(p[axis] / p.z), extent, rel_tol=1e-5) for p in frame):
            raise ValueError("Blender lens and exported field of view disagree")


def add_lighting(scene, doc, panorama=None):
    light = bpy.data.lights.new("Key", "SUN")
    light.energy = doc["energy"]
    light.angle = math.radians(doc.get("sun_angle", 4))
    sun = new_object(scene, light)
    direction = Y_UP_TO_Z_UP @ vector(doc["sun"])
    if not direction.length:
        raise ValueError("Sun direction is zero")
    sun.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    for index, source in enumerate(doc.get("lights", [])):
        if not source["visible"]:
            continue
        if source["angle"]:
            raise ValueError("This reference only supports local point lights")
        point = bpy.data.lights.new(f"Point {index + 1}", "POINT")
        point.energy = source["power"]
        point.color = vector(source["color"])
        point.shadow_soft_size = source["radius"]
        point.use_shadow = doc.get("local_shadows", False)
        new_object(scene, point).location = Y_UP_TO_Z_UP @ vector(source["position"])
    world = scene.world = bpy.data.worlds.new("Studio")
    if not world.node_tree:
        world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    ambient = tree.nodes.new("ShaderNodeBackground")
    ambient.inputs["Color"].default_value = (1, 1, 1, 1)
    ambient.inputs["Strength"].default_value = doc["ambient"]
    backdrop = tree.nodes.new("ShaderNodeBackground")
    backdrop.inputs["Color"].default_value = (*vector(doc["background"]), 1)
    backdrop.inputs["Strength"].default_value = 1
    if panorama:
        env = doc["environment"]
        source = env["map"]
        image = bpy.data.images.load(str(panorama.resolve()))
        if list(image.size) != [source["width"], source["height"]]:
            raise ValueError("Map dimensions differ from the embedded panorama")
        rgba = array.array("f", [0.0]) * (image.size[0] * image.size[1] * 4)
        image.pixels.foreach_get(rgba)
        original = base64.b64decode(source["pixels"], validate=True)
        if len(original) != len(rgba) * 2:
            raise ValueError("Map length does not match its dimensions")
        # EXR scan lines are top down. Blender exposes image pixels bottom up.
        row = image.size[0] * 4
        for y in range(image.size[1]):
            i = (image.size[1] - y - 1) * row
            expected = struct.unpack_from(f"<{row}e", original, y * row * 2)
            if any(a != b for a, b in zip(expected, rgba[i:i + row], strict=True)):
                raise ValueError(f"Panorama pixels differ on row {y}")
        tex = tree.nodes.new("ShaderNodeTexEnvironment")
        tex.image = image
        tex.interpolation = "Linear"
        coords = tree.nodes.new("ShaderNodeTexCoord")
        mapping = tree.nodes.new("ShaderNodeMapping")
        mapping.vector_type = "VECTOR"
        mapping.inputs["Rotation"].default_value[2] = -math.pi / 2 - math.radians(env["rotation"])
        tree.links.new(coords.outputs["Generated"], mapping.inputs["Vector"])
        tree.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
        for layer in ([ambient, backdrop] if env["visible"] else [ambient]):
            layer.inputs["Strength"].default_value = env["strength"]
            tree.links.new(tex.outputs["Color"], layer.inputs["Color"])
    path = tree.nodes.new("ShaderNodeLightPath")
    mix = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(path.outputs["Is Camera Ray"], mix.inputs[0])
    tree.links.new(ambient.outputs[0], mix.inputs[1])
    tree.links.new(backdrop.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], tree.nodes.new("ShaderNodeOutputWorld").inputs["Surface"])


def write_png(source, output):
    # Blender can embed file paths and host information even with visible stamps off.
    data = source.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("Expected PNG data")
    pos, png = 8, bytearray(data[:8])
    while pos < len(data):
        end = pos + int.from_bytes(data[pos:pos + 4], "big") + 12
        if end > len(data):
            raise ValueError("Incomplete PNG chunk")
        if data[pos + 4:pos + 8] not in {b"tEXt", b"zTXt", b"iTXt", b"eXIf", b"tIME"}:
            png.extend(data[pos:end])
        pos = end
    with output.open("xb") as stream:
        stream.write(png)


def render(doc, output, samples=32, count=0, cycles=False, panorama=None):
    scene = bpy.data.scenes.new("Reference")
    settings = scene.render
    settings.engine = "CYCLES" if cycles else "BLENDER_EEVEE"
    settings.threads_mode, settings.threads = "FIXED", 2
    settings.resolution_x, settings.resolution_y = WIDTH, HEIGHT
    settings.resolution_percentage = 100
    settings.pixel_aspect_x = settings.pixel_aspect_y = 1
    settings.image_settings.file_format = "PNG"
    settings.image_settings.color_mode, settings.image_settings.color_depth = "RGBA", "8"
    settings.use_stamp, settings.dither_intensity = False, 0
    if cycles:
        scene.cycles.device = "CPU"
        scene.cycles.samples = samples
        scene.cycles.use_adaptive_sampling = False
        scene.cycles.use_denoising = False
        scene.cycles.pixel_filter_type = "BOX"
        scene.cycles.max_bounces = 4
        if any(o["material"].get("glass") for o in doc["objects"]):
            scene.cycles.max_bounces = 9
            scene.cycles.transmission_bounces = 9
            scene.cycles.glossy_bounces = 9
            scene.cycles.diffuse_bounces = 9
            scene.cycles.blur_glossy = 0
        scene.cycles.seed = 42
        if scene.cycles.samples != samples:
            raise ValueError("Requested Cycles sample count was not applied")
    else:
        scene.eevee.taa_render_samples = samples
        if scene.eevee.taa_render_samples != samples:
            raise ValueError("Requested EEVEE sample count was not applied")
    scene.display_settings.display_device = "sRGB"
    view = scene.view_settings
    view.view_transform, view.look = "Standard", "None"
    view.gamma, view.exposure = 1, doc["exposure"]
    add_camera(scene, doc["camera"])
    add_lighting(scene, doc, panorama)
    for obj in doc["objects"]:
        if obj["visible"]:
            add_mesh(scene, obj)
    if len(scene.objects) <= 2:
        raise ValueError("Expected at least one visible mesh")
    with TemporaryDirectory() as temp:
        timings = []
        for index in range(count + 5 if count else 1):
            file = Path(temp) / f"frame-{index % 2}.png"
            settings.filepath = str(file)
            start = perf_counter_ns()
            status = bpy.ops.render.render(scene=scene.name, write_still=True)
            elapsed = (perf_counter_ns() - start) / 1e6
            if "FINISHED" not in status or not file.is_file() or file.stat().st_size == 0:
                raise RuntimeError(f"{settings.engine} render failed")
            timings.append(elapsed)
        if count:
            warm = sorted(timings[5:])
            median = (warm[(count - 1) // 2] + warm[count // 2]) * 0.5
            p95 = warm[math.ceil(0.95 * count) - 1]
            print(f"Blender {bpy.app.version_string} EEVEE {samples} samples, {WIDTH} × {HEIGHT}, "
                  f"{count} PNGs after 5 warmups. First {timings[0]:.3f} ms, "
                  f"median {median:.3f} ms, p95 {p95:.3f} ms")
        write_png(file, output)


def alternate(doc):
    objects = {obj["name"]: obj for obj in doc["objects"]}
    objects["Stage"]["visible"] = False
    objects["Porcelain"]["transform"]["rotation"] = [0, 29, 0]
    ring = objects["Copper"]["transform"]
    ring["rotation"] = [24, -16, 31]
    ring["position"][1] = 2.46
    doc["camera"].update(yaw=-0.49, pitch=0.51, target=[0, 1.25, 0], fov=33)
    doc["sun"] = [0.48, 0.8, 0.36]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "beauty", "mask_json", "mask"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--samples", type=int, choices=(1, 4, 8, 16, 32, 64, 128), default=32)
    parser.add_argument("--benchmark", type=int, default=0, metavar="COUNT")
    parser.add_argument("--path-reference", dest="cycles", action="store_true",
                        help="Use Cycles for an independent path-tracing image reference")
    parser.add_argument("--local-shadows", action="store_true",
                        help="Enable point light shadows in both lotus renders")
    parser.add_argument("--panorama", type=Path, help="OpenEXR exported from the same project")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--alternate", type=Path, metavar="ALT.json",
                        help="Save and render a second view of the built-in studio")
    mode.add_argument("--lotus", type=Path, metavar="LAMP.json",
                      help="Save and render the lotus without its ground and post-processing")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if args.cycles and args.benchmark:
        raise ValueError("The export-time benchmark is specific to EEVEE")
    if args.local_shadows and not args.lotus:
        raise ValueError("--local-shadows requires the lotus fixture")
    if args.benchmark and not 10 <= args.benchmark <= 600:
        raise ValueError("Choose 10 to 600 measured renders")
    outputs = [args.beauty, args.mask_json, args.mask]
    if args.alternate:
        outputs.append(args.alternate)
    if args.lotus:
        outputs.append(args.lotus)
    if len({p.resolve() for p in outputs}) != len(outputs) or any(p.exists() for p in outputs):
        raise ValueError("Choose distinct unused output paths")
    doc = json.loads(args.source.read_text(encoding="utf-8"))
    json.dumps(doc, allow_nan=False)
    if args.panorama:
        if doc["version"] not in (9, 11) or not args.cycles or not doc.get("environment") or args.lotus:
            raise ValueError("Use --path-reference and a version 9 or 11 world with its exported EXR")
    elif doc["version"] not in (1, 2, 3, 16) or doc.get("environment"):
        raise ValueError("Expected a version 1, 2, 3 or 16 scene")
    if args.lotus:
        if len(doc.get("lights", [])) != 3 or sum("rig" in o for o in doc["objects"]) != 17:
            raise ValueError("Expected the animated lotus fixture")
        doc.update(vignette=0, bloom=0, composite={}, soft_highlights=False)
        doc["local_shadows"] = args.local_shadows
        if args.local_shadows:
            doc["version"] = 3
        for obj in doc["objects"]:
            obj["cast_shadow"] = True
            if obj["name"] == "Slate":
                obj["visible"] = False
        with args.lotus.open("x", encoding="utf-8") as stream:
            json.dump(doc, stream, allow_nan=False, separators=(",", ":"))
    composite = doc.get("composite", {})
    if any(o["material"].get("glass") for o in doc["objects"]):
        if not args.cycles or doc["version"] != 11 or not args.panorama:
            raise ValueError("Glass requires a version 11 Cycles reference with a panorama")
    if composite.get("layers") and not composite.get("bypass"):
        raise ValueError("Bypass the compositor for a lighting comparison")
    if doc["grid"] or doc["bloom"] or doc["fog"] or doc.get("soft_highlights"):
        raise ValueError("Turn off grid, bloom and fog for the studio comparison")
    if (doc.get("aperture") or doc.get("vignette") or (doc.get("lights") and not args.lotus)
            or doc.get("emitter", {}).get("enabled")
            or any(o.get("texture") or o["material"].get("pattern")
                   or (not o.get("cast_shadow", True) and not o["material"].get("glass"))
                   for o in doc["objects"])):
        raise ValueError("Use the supported directional-light fixtures without extra effects")
    if args.alternate:
        alternate(doc)
        with args.alternate.open("x", encoding="utf-8") as stream:
            json.dump(doc, stream, allow_nan=False, separators=(",", ":"))
    render(doc, args.beauty, args.samples, args.benchmark, cycles=args.cycles, panorama=args.panorama)
    doc.pop("environment", None)
    doc.update(ambient=0, energy=0, exposure=0, background=[0, 0, 0], lights=[])
    for obj in doc["objects"]:
        obj["material"].pop("glass", None)
        obj["material"].update(color=[1, 1, 1], emission=1, metallic=0, roughness=1)
    render(doc, args.mask, args.samples, cycles=args.cycles)
    with args.mask_json.open("x", encoding="utf-8") as stream:
        json.dump(doc, stream, allow_nan=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
