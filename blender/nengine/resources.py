# SPDX-License-Identifier: GPL-3.0-or-later
"""Render and audit planning for a single Blender installation."""
from collections.abc import Mapping
import math
import os
import sys

from .engine.js import Obj, freeze_data, undefined


def _read(source, key, default):
    value = source.get(key, default) if isinstance(source, Mapping) else getattr(source, key, default)
    return default if value is undefined else value


def _positive(value, label, minimum=1):
    if type(value) not in (int,float) or not math.isfinite(value) or int(value)!=value or value<minimum:
        raise ValueError(f'{label} must be a whole number of at least {minimum}')
    return int(value)


def probeHardware(options=None):
    """Read the local render engine and current memory budget."""
    import bpy
    from . import crew
    from .job import processes
    scene = bpy.context.scene
    prefs = bpy.context.preferences.addons.get(__package__)
    limit = prefs.preferences.processes if prefs else 1
    count = processes(min(limit, _positive(_read(options,'workers',limit),'workers')))
    total, available = crew.memory()
    if total and available is not None:
        count = max(1, min(count, int((available-crew.reserve(total))/(.6*crew.GiB))))
    render = scene.render if scene else None
    engine = render.engine if render else None
    device = scene.cycles.device if engine=='CYCLES' and hasattr(scene,'cycles') else None
    return freeze_data(Obj(
        platform=sys.platform, blender=tuple(bpy.app.version),
        cpu=Obj(logicalCores=os.cpu_count() or 1, renderThreads=render.threads if render else None),
        memory=Obj(availableBytes=available,usableGB=None if available is None else available/2**30),
        renderer=Obj(engine=engine, cyclesDevice=device),
        defaults=Obj(cpuAuditWorkers=count,decodeQaWorkers=1,captureWorkers=1),
        cpuAuditWorkers=count), True)


profileHardware=probeHardware


def getAuditWorkerCount(override=None,profile=None):
    """Return a bounded worker count, leaving headroom for Blender and the desktop."""
    if profile is None:
        profile=probeHardware()
    defaults=_read(profile,'defaults',None)
    available=_positive(_read(profile,'cpuAuditWorkers',_read(defaults,'cpuAuditWorkers',1)),'cpuAuditWorkers')
    requested=available if override is None else _positive(override,'workers')
    return min(available, requested)


def recommendSchedule(options=None, **overrides):
    """Partition a take into GOP-aligned intervals and plan the native CPU work.

    Frame offsets start at zero and interval ends are exclusive. Blender controls
    internal render threads and devices. There is one writer for each sequence.
    """
    import bpy
    from .engine.capture.capture_sharded import planShards
    frame=bpy.context.scene
    render=frame.render if frame else None
    def value(key, default):
        return overrides.get(key,_read(options,key,default))
    known={'width','height','samples','fps','gopFrames','totalFrames','profile','mode','workers'}
    extra=set(overrides)-known
    if options is not None:
        extra.update(set(options if isinstance(options,Mapping) else vars(options))-known)
    if extra:
        raise ValueError('Unknown schedule fields '+', '.join(sorted(extra)))
    width=_positive(value('width',render.resolution_x*render.resolution_percentage//100 if render else 3840),'width')
    height=_positive(value('height',render.resolution_y*render.resolution_percentage//100 if render else 2160),'height')
    frames=_positive(value('totalFrames',frame.frame_end-frame.frame_start+1 if frame else 0),'totalFrames',0)
    gop=_positive(value('gopFrames',120),'gopFrames')
    samples=_positive(value('samples',4),'samples')
    fps=value('fps',render.fps/render.fps_base if render else 60)
    if type(fps) not in (int,float) or not math.isfinite(fps) or fps<=0:
        raise ValueError('fps must be positive and finite')
    workers=getAuditWorkerCount(value('workers',None),value('profile',None))
    pixels=width*height
    tier='4k' if pixels>=3840*2160*.75 else '1080p' if pixels<=1920*1080*1.15 else '1440p'
    span={'4k':4800,'1080p':6000,'1440p':5400}[tier]
    return freeze_data(Obj(
        resolution=Obj(width=width,height=height,pixels=pixels,tier=tier),
        render=Obj(mode=value('mode',render.engine if render else None),samples=samples,
                   fps=fps,gopFrames=gop,totalFrames=frames),
        captureWorkers=1, maxCaptureWorkers=1, cpuAuditWorkers=workers,
        seekParityWorkers=min(3,workers),postQaWorkers=1,auditChunkHaloFrames=2,
        shards=planShards(0,frames,1,gop,span) if frames else []), True)


planConcurrency=recommendSchedule
