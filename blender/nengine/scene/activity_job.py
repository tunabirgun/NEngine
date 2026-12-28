# SPDX-License-Identifier: GPL-3.0-or-later
"""Build takes in the current Blender installation, then append the finished collection."""
import json
from math import ceil

import bpy

from ..job import Job, Refused
from .activities import activity, TITLES
from .take import bake_take


_SAVED_TYPES = ('actions', 'armatures', 'cameras', 'curves', 'lights', 'materials',
                'meshes', 'node_groups', 'objects', 'textures', 'images')


def _write_take(folder, created):
    # Blender resets fake users on append. Keep the selected names in the
    # transient job description and restore the exact imported IDs on load.
    keep = {}
    for group in _SAVED_TYPES:
        names = [block.name for block in getattr(bpy.data, group) if block.use_fake_user]
        if names:
            keep[group] = names
    bpy.data.libraries.write(str(folder/'take.blend'), {created}, path_remap='NONE', compress=True)
    desc = {'collection': created.name, 'keep': keep, 'keep_collection': created.use_fake_user}
    (folder/'take.json').write_text(json.dumps(desc), encoding='utf-8')


def calculate(inputs, part, parts, folder, say):
    """Called only by Blender's background job process."""
    key = inputs['activity']
    say('Planning '+TITLES[key])
    take = activity(key, **inputs['options'])
    start = inputs['first_second']
    last = min(take.seconds, start+inputs['seconds']) if inputs['seconds'] else take.seconds
    if not 0 <= start < last:
        raise Refused(f'The chosen interval starts outside this {take.seconds:.2f} second action')
    def progress(i,n):
        say('Baking '+take.title, at=i, of=n)
    created = bake_take(take, start=inputs['start'], step=inputs['step'], location=inputs['location'],
                        fps=inputs['fps'], first_second=start, last_second=last, progress=progress)
    created['ne_recipe'] = json.dumps(inputs)
    created['ne_source_seconds'] = take.seconds
    say('Writing native animation')
    _write_take(folder, created)


class ActivityJob(Job):
    def __init__(self, context, key, *, first_second=0, seconds=0, step=1, **settings):
        if key not in TITLES:
            raise Refused('Choose an activity')
        scene = context.scene
        self.scene_id = scene.session_uid
        self.target_id = context.collection.session_uid
        input_data = dict(activity=key, options=settings, fps=scene.render.fps/scene.render.fps_base,
                          first_second=first_second, seconds=seconds, step=step,
                          start=scene.frame_current, location=list(scene.cursor.location))
        super().__init__([('scene.activity_job:calculate', 1)],input_data)

    def finish(self, context):
        if self.state != 'done':
            raise Refused('Wait for the action to finish')
        try:
            scene = context.scene
            target = next((c for c in [scene.collection, *scene.collection.children_recursive]
                           if c.session_uid == self.target_id),None)
            if scene.session_uid != self.scene_id or target is None or not target.is_editable:
                raise Refused('The destination changed. Run the action again in the intended scene')
            if abs(self.inputs['fps']-scene.render.fps/scene.render.fps_base) > 1e-6:
                raise Refused('The scene frame rate changed. Run the action again at the new rate')
            desc = json.loads((self.folder/'take.json').read_text(encoding='utf-8'))
            name = desc['collection']
            retained = []
            # Blender remembers the source path on reusable data even after a local
            # append. Copy just the freshly imported entries carrying that reference.
            previous = set(bpy.data.all_ids)
            with bpy.data.libraries.load(str(self.folder/'take.blend'), link=False, recursive=True) as (available, chosen):
                if name not in available.collections:
                    raise Refused('The calculated take is missing its collection')
                chosen.collections = [name]
                for group in _SAVED_TYPES:
                    names = desc.get('keep', {}).get(group)
                    if names:
                        present = set(getattr(available, group))
                        setattr(chosen, group, [n for n in names if n in present])
                        retained.append(group)
            result, = chosen.collections
            if not result:
                raise Refused('Could not append this activity')
            imported = [block for block in bpy.data.all_ids if block not in previous]
            if any(block.library for block in imported):
                raise Refused('A mesh or action could not be brought into the current file')
            if desc.get('keep_collection') and result not in previous:
                result.use_fake_user = True
            for group in retained:
                for block in getattr(chosen, group):
                    if block is not None and block not in previous:
                        block.use_fake_user = True
            copies = [(block, block.copy(), block.name) for block in imported if block.library_weak_reference]
            for original, local, _ in copies:
                if original == result:
                    result = local
                if original.use_fake_user:
                    local.use_fake_user = True
                    original.use_fake_user = False
                original.user_remap(local)
            disposable = [original for original, _, _ in copies if original.users == 0]
            disposable.extend(block for block in imported if block.id_type == 'LIBRARY')
            if disposable:
                bpy.data.batch_remove(ids=disposable)
            for _, local, title in copies:
                local.name = title
            if any(block not in previous and block.library_weak_reference for block in bpy.data.all_ids):
                raise Refused('The activity still refers to the temporary Blender file')
            target.children.link(result)
            scene.frame_end = max(scene.frame_end, ceil(result['ne_start'] + result['ne_duration']))
            context.view_layer.update()
            return result
        finally:
            self.close()
