# SPDX-License-Identifier: GPL-3.0-or-later
"""EEVEE shadow-map caching helpers and per-sample shadow redraw checks."""
import bpy

_EEVEE_ENGINES = ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT')
_GEOMETRY_TYPES = {'MESH', 'CURVE', 'SURFACE', 'META', 'FONT'}


def _is_eevee(scene):
    return scene.render.engine in _EEVEE_ENGINES


def _can_edit(item, prop):
    return bool(getattr(item, 'is_editable', True)) and not item.is_property_readonly(prop)


def _set_prop(item, prop, value):
    if not _can_edit(item, prop):
        return False
    try:
        setattr(item, prop, value)
        return True
    except (AttributeError, RuntimeError):
        return False


def _transparent_materials(materials):
    """Return materials whose shader tree can transmit light through alpha or transparency."""
    memo = {}

    def clear(tree, seen=()):
        if tree is None or tree in seen:
            return False
        if tree in memo:
            return memo[tree]
        next_seen = (*seen, tree)
        hit = False
        for node in tree.nodes:
            if node.mute:
                continue
            if node.type in ('BSDF_TRANSPARENT', 'HOLDOUT'):
                hit = True
                break
            if node.type == 'BSDF_PRINCIPLED':
                alpha = node.inputs.get('Alpha')
                if alpha is not None and (alpha.is_linked or alpha.default_value < 1.0):
                    hit = True
                    break
            if node.type == 'GROUP' and node.node_tree and clear(node.node_tree, next_seen):
                hit = True
                break
        if hit or not seen:
            memo[tree] = hit
        return hit

    return {mat for mat in materials if mat.node_tree and clear(mat.node_tree)}


def _iter_scene_objects(scene, *, render_only=False):
    seen_objs = set()
    seen_cols = set()

    def walk(collection):
        if collection in seen_cols or (render_only and collection.hide_render):
            return
        seen_cols.add(collection)
        for obj in collection.objects:
            if render_only and obj.hide_render:
                continue
            if obj not in seen_objs:
                seen_objs.add(obj)
                yield obj
            if obj.instance_type == 'COLLECTION' and obj.instance_collection:
                yield from walk(obj.instance_collection)
        for child in collection.children:
            yield from walk(child)

    yield from walk(scene.collection)


def _node_tree_materials(tree, seen=None):
    if tree is None:
        return
    if seen is None:
        seen = set()
    if tree in seen:
        return
    seen.add(tree)
    for node in tree.nodes:
        if node.mute:
            continue
        if node.type == 'GROUP' and node.node_tree:
            yield from _node_tree_materials(node.node_tree, seen)
        for inp in node.inputs:
            if inp.type == 'MATERIAL' and not inp.is_linked and inp.default_value is not None:
                yield inp.default_value


def _object_materials(obj):
    mats = []
    seen = set()
    for slot in obj.material_slots:
        if slot.material is not None and slot.material not in seen:
            seen.add(slot.material)
            mats.append(slot.material)
    for mod in getattr(obj, 'modifiers', ()):
        if mod.type != 'NODES' or not mod.node_group or not mod.show_render:
            continue
        for item in mod.node_group.interface.items_tree:
            if (getattr(item, 'item_type', None) == 'SOCKET'
                    and item.in_out == 'INPUT'
                    and item.socket_type == 'NodeSocketMaterial'):
                val = getattr(mod.properties.inputs, item.identifier).value
                if isinstance(val, bpy.types.Material) and val not in seen:
                    seen.add(val)
                    mats.append(val)
        for mat in _node_tree_materials(mod.node_group):
            if mat not in seen:
                seen.add(mat)
                mats.append(mat)
    return mats


class ShadowCache:
    """Record of changes applied by cache_shadows, with restore() and context-manager support."""

    def __init__(self, *, engine, applied, materials=(), objects=(), mixed=(), kept=(),
                 uneditable_materials=(), uneditable_objects=(),
                 saved_materials=(), saved_objects=()):
        self.engine = engine
        self.applied = applied
        self.materials = tuple(materials)
        self.objects = tuple(objects)
        self.mixed = tuple(mixed)
        self.kept = tuple(kept)
        self.uneditable_materials = tuple(uneditable_materials)
        self.uneditable_objects = tuple(uneditable_objects)
        self._saved_materials = list(saved_materials)
        self._saved_objects = list(saved_objects)

    def restore(self):
        """Restore every material and object changed by cache_shadows."""
        for mat, value in reversed(self._saved_materials):
            try:
                mat.use_transparent_shadow = value
            except (ReferenceError, AttributeError, RuntimeError):
                pass
        for obj, value in reversed(self._saved_objects):
            try:
                obj.visible_shadow = value
            except (ReferenceError, AttributeError, RuntimeError):
                pass
        self._saved_materials.clear()
        self._saved_objects.clear()

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.restore()
        return False

    def __repr__(self):
        return (f'ShadowCache(engine={self.engine!r}, applied={self.applied!r}, '
                f'materials={len(self.materials)}, objects={len(self.objects)}, '
                f'mixed={len(self.mixed)}, uneditable_materials={len(self.uneditable_materials)}, '
                f'uneditable_objects={len(self.uneditable_objects)})')


def cache_shadows(scene=None, *, keep=()):
    """Switch off EEVEE transparent shadows so shadow maps draw once per frame.

    Objects made only of see-through materials stop casting shadows. Mixed objects
    keep a full shadow and are listed in ``mixed``. Pass material names in ``keep``
    to leave those materials unchanged. Does nothing on non-EEVEE engines.
    """
    scene = scene or bpy.context.scene
    engine = scene.render.engine
    if not _is_eevee(scene):
        return ShadowCache(engine=engine, applied=False)

    if keep is None:
        keep_names = set()
    elif isinstance(keep, str):
        keep_names = {keep}
    else:
        keep_names = {m.name if isinstance(m, bpy.types.Material) else str(m) for m in keep}

    all_materials = list(bpy.data.materials)
    transparent = _transparent_materials(all_materials)

    changed_materials = []
    kept = []
    uneditable_materials = []
    saved_materials = []
    for mat in all_materials:
        if mat.name in keep_names:
            kept.append(mat.name)
            continue
        if not getattr(mat, 'use_transparent_shadow', False):
            continue
        if _set_prop(mat, 'use_transparent_shadow', False):
            saved_materials.append((mat, True))
            changed_materials.append(mat.name)
        else:
            uneditable_materials.append(mat.name)

    changed_objects = []
    mixed = []
    uneditable_objects = []
    saved_objects = []
    for obj in _iter_scene_objects(scene):
        if obj.type not in _GEOMETRY_TYPES or not obj.data:
            continue
        mats = _object_materials(obj)
        if not mats:
            continue
        disabled_clear = [m in transparent and m.name not in keep_names for m in mats]
        if all(disabled_clear):
            if obj.visible_shadow:
                if _set_prop(obj, 'visible_shadow', False):
                    saved_objects.append((obj, True))
                    changed_objects.append(obj.name)
                else:
                    uneditable_objects.append(obj.name)
        elif any(disabled_clear) and obj.visible_shadow:
            mixed.append(obj.name)

    return ShadowCache(
        engine=engine,
        applied=True,
        materials=changed_materials,
        objects=changed_objects,
        mixed=mixed,
        kept=kept,
        uneditable_materials=uneditable_materials,
        uneditable_objects=uneditable_objects,
        saved_materials=saved_materials,
        saved_objects=saved_objects,
    )


def check_shadow_cache(scene=None):
    """Report what causes EEVEE to redraw shadow maps on every sample."""
    scene = scene or bpy.context.scene
    engine = scene.render.engine
    if not _is_eevee(scene) or not getattr(scene.eevee, 'use_shadows', True):
        return {
            'ok': True,
            'engine': engine,
            'transparent_materials': [],
            'jittered_lights': [],
        }

    candidates = set()
    jittered_lights = set()
    for obj in _iter_scene_objects(scene, render_only=True):
        if obj.type == 'LIGHT' and obj.data:
            if obj.data.use_shadow and getattr(obj.data, 'use_shadow_jitter', False):
                jittered_lights.add(obj.name)
        elif obj.type in _GEOMETRY_TYPES and obj.data and obj.visible_shadow:
            for mat in _object_materials(obj):
                if getattr(mat, 'use_transparent_shadow', False):
                    candidates.add(mat)

    transparent_materials = sorted(mat.name for mat in _transparent_materials(candidates))
    lights = sorted(jittered_lights)
    return {
        'ok': not (transparent_materials or lights),
        'engine': engine,
        'transparent_materials': transparent_materials,
        'jittered_lights': lights,
    }


__all__ = ('ShadowCache', 'cache_shadows', 'check_shadow_cache')
