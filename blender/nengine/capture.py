# SPDX-License-Identifier: GPL-3.0-or-later
"""Render stills and resumable sequences through Blender's own render engine."""
from contextlib import contextmanager, suppress
from hashlib import blake2b
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy

from .crew import CancelledError, render_slot
from .engine.capture.index import planShards, planUnits
from .ui import output
from .ui.output.files import publish
from .ui.output import (FILM_LIMITS, audit_film, diff_films, encode_picture,
                        replace_soundtrack, verify_rendered_mp4)
from .ui.output.formats import _STAMP_BOOL_PROPS


def _digest(path):
    digest = blake2b(digest_size=24)
    with path.open('rb') as data:
        for chunk in iter(lambda: data.read(1024*1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def _source(scene):
    if not bpy.data.filepath or bpy.data.is_dirty:
        raise ValueError('Save the project before starting or resuming a checkpointed render')
    base = Path(bpy.data.filepath)
    assets = sorted(set(bpy.utils.blend_paths(absolute=True,packed=False)))
    result = [str(bpy.app.version),scene.name, _digest(base)]
    for asset in assets:
        path = Path(asset)
        if not path.is_file():
            raise ValueError(f'Cannot verify external asset {path.name}. Use a new directory without resume.')
        result.append(_digest(path))
    r = scene.render
    result.extend([r.engine, r.resolution_x, r.resolution_y, r.resolution_percentage,
                   r.fps, r.fps_base, scene.camera.name if scene.camera else None])
    return blake2b(json.dumps(result).encode(),digest_size=24).hexdigest()


DEFAULT_RUN_SIZE = 24


def _render(stop=None, **kwargs):
    with render_slot(block=bpy.app.background, stop=stop):
        return bpy.ops.render.render(**kwargs)


def _set_range(scene, start, end):
    if start > scene.frame_end:
        scene.frame_end = end
        scene.frame_start = start
    else:
        scene.frame_start = start
        scene.frame_end = end


@contextmanager
def _settings(scene, depth, alpha):
    r, im = scene.render, scene.render.image_settings
    def keep(item,keys):
        return {k:getattr(item,k) for k in keys if hasattr(item,k)}
    def restore(item,values):
        for k,v in values.items():
            setattr(item,k,v)
    was = (scene.frame_current,scene.frame_subframe)
    frame_range = (scene.frame_start,scene.frame_end)
    timeline = keep(scene, ('frame_step','use_preview_range'))
    original = keep(r, ('filepath','use_file_extension','use_overwrite','use_placeholder',
                        'stamp_note_text',*_STAMP_BOOL_PROPS))
    images = keep(im, ('media_type','file_format','color_mode','color_depth','compression'))
    try:
        if hasattr(im,'media_type'):
            im.media_type = 'IMAGE'
        im.file_format = 'PNG'
        im.color_depth = str(depth)
        im.color_mode = 'RGBA' if alpha else 'RGB'
        im.compression = 15
        output.clear_optional_metadata(scene)
        r.use_file_extension, r.use_overwrite, r.use_placeholder = True, True, False
        scene.frame_step = 1
        scene.use_preview_range = False
        yield
    finally:
        _set_range(scene, *frame_range)
        restore(scene, timeline)
        restore(im, images)
        restore(r, original)
        scene.frame_set(was[0],subframe=was[1])


def _record(folder, signature):
    ledger = folder/'.frame-cache.json'
    if ledger.is_symlink():
        raise ValueError('Frame cache must be a regular local file')
    if ledger.exists():
        stored = json.loads(ledger.read_text(encoding='utf-8'))
        if stored.get('source') != signature or not isinstance(stored.get('files'),dict):
            raise ValueError('The scene, its assets or output options changed. Choose a fresh folder.')
        return ledger, stored
    return ledger, {'source':signature, 'files':{}}


def render_frames(directory, *, scene=None, first=None, last=None, depth=16, alpha=False,
                  resume=False, stop=None, progress=None, fixed_camera=False,
                  run_size=DEFAULT_RUN_SIZE):
    """Write an inclusive frame range. Existing images are never overwritten.

    Neighbouring missing frames render in animation runs (24 frames at a time by
    default). For resumable work, save the blend and use resume=True from the
    first call. A local cache records which frames finished. A callback stop()
    can pause the run between frames. Pass progress(frame, path) to track
    completed frames.
    """
    scene = scene or bpy.context.scene
    if scene!=bpy.context.scene:
        raise ValueError('Activate the scene to render first')
    first = scene.frame_start if first is None else first
    last = scene.frame_end if last is None else last
    if type(first) is not int or type(last) is not int or first>last or depth not in (8,16):
        raise ValueError('Use an ordered integer frame range and an 8- or 16-bit depth')
    if type(run_size) is not int or run_size<1:
        raise ValueError('Use a positive integer run size')
    if not str(directory).strip():
        raise ValueError('Choose a frame directory')
    if fixed_camera:
        from .scene.diorama import check_fixed_camera
        moved = check_fixed_camera(scene, first=first, last=last)
        if moved:
            raise ValueError(f'Camera changes at frame {moved[0]} in a fixed shot')
    folder = Path(bpy.path.abspath(str(directory))).expanduser().resolve()
    folder.mkdir(exist_ok=True,parents=True)
    if resume:
        signature = [_source(scene),int(depth),bool(alpha)]
        ledger, state = _record(folder,signature)
    r = scene.render
    width,height = (int(x*r.resolution_percentage/100) for x in (r.resolution_x,r.resolution_y))
    if r.use_border and r.use_crop_to_border:
        raise ValueError('Disable Crop to Render Region before capturing a full sequence')
    ready = []
    with suppress(CancelledError), TemporaryDirectory(prefix='.frames-',dir=folder) as d, _settings(scene,depth,alpha):
        work = Path(d)

        def finish(frame, scratch, target):
            if not scratch.is_file():
                raise RuntimeError(f'Render interrupted at frame {frame}')
            image = output.inspect_png(scratch)
            if (image['width'],image['height'],image['bit_depth'])!=(width,height,depth):
                raise ValueError(f'Unexpected rendered frame dimensions or depth at frame {frame}')
            if target.is_symlink():
                raise FileExistsError(target)
            publish(scratch, target)
            scratch.unlink(missing_ok=True)
            if resume:
                state['files'][target.name] = _digest(target)
                draft = work/'progress.json'
                draft.write_text(json.dumps(state),encoding='utf-8')
                draft.replace(ledger)
            ready.append(target)
            if progress:
                progress(frame,target)

        n = first
        while n <= last:
            if stop is not None and stop():
                break
            target = folder/f'{n:06d}.png'
            if target.is_symlink():
                raise FileExistsError(target)
            if target.exists():
                if not resume or state['files'].get(target.name) != _digest(target):
                    raise FileExistsError(f'{target.name} already exists and is not a verified frame of this take')
                ready.append(target)
                if progress:
                    progress(n,target)
                n += 1
                continue
            end = n
            limit = min(last, n + run_size - 1)
            while end < limit:
                nxt = folder/f'{end+1:06d}.png'
                if nxt.is_symlink() or nxt.exists():
                    break
                end += 1
            if end == n:
                scratch = work/target.name
                scene.frame_set(n)
                r.use_overwrite = True
                r.filepath = str(scratch)
                result = _render(write_still=True,scene=scene.name,stop=stop)
                if result!={'FINISHED'} or not scratch.is_file():
                    raise RuntimeError(f'Render interrupted at frame {n}')
                finish(n, scratch, target)
                n += 1
                continue
            run_dir = work/f'run-{n}'
            run_dir.mkdir()
            scene.frame_set(n)
            _set_range(scene, n, end)
            r.use_overwrite = False
            r.filepath = str(run_dir/'######')
            expected = n
            stopped = False
            error = None

            def skip_rest(after):
                for rem in range(after+1, end+1):
                    Path(r.frame_path(frame=rem)).touch()

            def on_write(sc, _depsgraph=None):
                nonlocal expected, stopped, error
                if sc != scene or stopped or error is not None:
                    return
                frame = sc.frame_current
                if frame != expected:
                    error = RuntimeError(f'Render interrupted at frame {expected}')
                    skip_rest(frame)
                    return
                try:
                    finish(frame, Path(r.frame_path(frame=frame)), folder/f'{frame:06d}.png')
                    expected = frame + 1
                    if frame < end and stop is not None and stop():
                        stopped = True
                        skip_rest(frame)
                except BaseException as exc:
                    error = exc
                    skip_rest(frame)

            bpy.app.handlers.render_write.append(on_write)
            try:
                result = _render(animation=True,scene=scene.name,stop=stop)
            finally:
                bpy.app.handlers.render_write.remove(on_write)
            if error is not None:
                raise error
            if stopped:
                break
            if result!={'FINISHED'} or expected <= end:
                raise RuntimeError(f'Render interrupted at frame {min(expected, end)}')
            n = end + 1
    return ready


def render_still(directory, *, scene=None, frame=None, **options):
    scene = scene or bpy.context.scene
    n = scene.frame_current if frame is None else frame
    return render_frames(directory,scene=scene,first=n,last=n,**options)[0]


def encode(frames, audio_path, output_path, *, stop=None, **options):
    """Encode an image sequence and an optional WAV into a new MP4 in Blender."""
    with render_slot(block=bpy.app.background, stop=stop):
        return output.assemble_png_wav_mp4(frames, audio_path, output_path, **options)

class RenderPipeline:
    """A reusable Blender render configuration for one scene.

    Settings apply only during rendering. Pass a directory for all frames of
    the take. Frame numbers and the inclusive range follow the scene timeline.
    """

    def __init__(self, options=None, **settings):
        from collections.abc import Mapping
        from .engine.js import Obj
        if options is not None:
            if not isinstance(options,(Mapping,Obj)):
                raise TypeError('Use a mapping or engine parameters')
            values = dict(options) if isinstance(options,Mapping) else vars(options)
            settings = {**values, **settings}
        self.scene = settings.pop('scene',None) or bpy.context.scene
        self.directory = settings.pop('directory',None)
        self.width = self.height = None
        if 'width' in settings or 'height' in settings:
            self.setSize(settings.pop('width',None),settings.pop('height',None))
        extra = set(settings)-{'depth','alpha','resume','stop','progress','run_size'}
        if extra:
            raise ValueError('Unsupported native render options '+', '.join(sorted(extra)))
        self.settings=settings

    def setSize(self,width,height):
        if any(type(v) is not int or not 4<=v<=65536 for v in (width,height)):
            raise ValueError('Choose integer dimensions between 4 and 65536 pixels')
        self.width,self.height=width,height
        return self

    def info(self):
        if self.scene is None:
            raise RuntimeError('This pipeline is closed')
        r=self.scene.render
        return {'width':self.width or r.resolution_x*r.resolution_percentage//100,
                'height':self.height or r.resolution_y*r.resolution_percentage//100,
                'engine':r.engine,'fps':r.fps/r.fps_base,'scene':self.scene.name}

    def frames(self,first=None,last=None,*,directory=None,**settings):
        if self.scene is None:
            raise RuntimeError('This pipeline is closed')
        folder=self.directory if directory is None else directory
        if folder is None:
            raise ValueError('Choose a frame directory')
        options={**self.settings,**settings}
        r=self.scene.render
        original=(r.resolution_x,r.resolution_y,r.resolution_percentage)
        try:
            if self.width is not None:
                r.resolution_x,r.resolution_y,r.resolution_percentage=self.width,self.height,100
                if (r.resolution_x,r.resolution_y)!=(self.width,self.height):
                    raise ValueError('Dimensions are outside the current Blender limits')
            return render_frames(folder,scene=self.scene,first=first,last=last,**options)
        finally:
            if self.width is not None:
                r.resolution_x,r.resolution_y,r.resolution_percentage=original

    def renderFrame(self,frame=None,**settings):
        if self.scene is None:
            raise RuntimeError('This pipeline is closed')
        n=self.scene.frame_current if frame is None else frame
        result=self.frames(n,n,**settings)
        return result[0] if result else None

    render=renderFrame

    def dispose(self):
        self.settings.clear()
        self.scene=self.directory=None

    def __enter__(self):
        if self.scene is None:
            raise RuntimeError('This pipeline is closed')
        return self

    def __exit__(self,*_):
        self.dispose()
