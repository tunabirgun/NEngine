# SPDX-License-Identifier: GPL-3.0-or-later
"""Local film inspection with Blender's sequencer. All frame numbers here start at zero."""
from contextlib import contextmanager
from math import ceil, floor, isfinite
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
from types import MappingProxyType
import zlib

import bpy
import numpy as np

from .assembly import (_configure_vse_color_passthrough, _inspect_mp4_atoms,
                       _resolve_path, render_sequence_scene)
from .audio import measure_audio_file
from .files import publish
from .formats import clear_optional_metadata, configure_mp4_export


# The thresholds are those of NEngine's capture/film_audit. Blender supplies
# display-referred RGB, so chroma and luma are measured after native decoding.
FILM_LIMITS = MappingProxyType(dict(
    longSide=720, fpsTolerance=.001, darkRatio=.7, darkWindowSeconds=.5,
    darkMaxSeconds=.5, darkStepRatio=.2, darkStepMin=8, blackMean=2,
    blackMinSeconds=.5, stillSeconds=2, stillPixelFraction=.00004,
    stillPixelDiff=12, repeatMaxMean=.2, repeatNeighborMinMean=.5,
    joinRatio=1.1, joinPad=.75, joinLocalBlock=8, joinLocalDiff=24,
    soundSampleDiff=1024,
))


class _Reader:
    def __init__(self, scene, path, scratch, scale, long_side):
        self.scene, self.path = scene, path
        if not path.is_file():
            raise FileNotFoundError(path)
        scene.render.fps = 60
        scene.render.fps_base = 1.
        seq = scene.sequence_editor_create()
        movie = seq.strips.new_movie(name='Picture', filepath=str(path), channel=1,
                                     frame_start=1, fit_method='ORIGINAL')
        item = movie.elements[0]
        self.width, self.height = int(item.orig_width), int(item.orig_height)
        self.fps = float(item.orig_fps)
        self.frames = int(movie.right_handle - movie.left_handle)
        self.tags = dict(movie.metadata() or {})
        if min(self.width, self.height, self.fps, self.frames)<=0 or not isfinite(self.fps):
            raise ValueError('No readable video stream')
        self.scratch = scratch/'picture.tga'
        render = scene.render
        render.fps = max(1,round(self.fps))
        render.fps_base = render.fps/self.fps
        scene.frame_start, scene.frame_end = 1, self.frames
        render.resolution_x, render.resolution_y = self.width, self.height
        if (render.resolution_x,render.resolution_y)!=(self.width,self.height):
            raise ValueError('Unsupported video dimensions')
        if long_side:
            scale = min(scale, long_side/max(self.width, self.height))
        render.resolution_percentage = max(1,round(100*scale))
        render.use_file_extension = False
        render.filepath = str(self.scratch)
        render.image_settings.media_type = 'IMAGE'
        render.image_settings.file_format = 'TARGA_RAW'
        render.image_settings.color_mode = 'RGB'
        _configure_vse_color_passthrough(scene)
        clear_optional_metadata(scene)

    def read(self, frame):
        if not 0<=frame<self.frames:
            raise IndexError(frame)
        self.scene.frame_set(frame+1)
        self.scratch.unlink(missing_ok=True)
        with bpy.context.temp_override(scene=self.scene):
            result = bpy.ops.render.render(write_still=True, scene=self.scene.name)
        if result!={'FINISHED'} or not self.scratch.is_file():
            raise RuntimeError(f'Could not read video frame {frame}')
        # Blender's uncompressed TGA gives byte-exact display values. Only one
        # small scratch picture is live, regardless of the length of the take.
        raw = self.scratch.read_bytes()
        w,h,depth,flags = struct.unpack_from('<HHBB',raw,12)
        if raw[:3]!=b'\x00\x00\x02' or depth!=24 or not w or not h or flags&16:
            raise ValueError('Unexpected Blender video preview format')
        image = np.frombuffer(raw,'u1',count=w*h*3,offset=18).reshape(h,w,3)
        return (image if flags&32 else image[::-1])[:,:,::-1]


@contextmanager
def _open_video(path, *, scale=1., long_side=None):
    if not 0<scale<=1:
        raise ValueError('Choose an image scale above zero and at most one')
    with TemporaryDirectory(prefix='film-',dir=bpy.app.tempdir or None) as temp:
        scene = bpy.data.scenes.new('Film inspection')
        try:
            yield _Reader(scene,_resolve_path(path),Path(temp),scale,long_side)
        finally:
            bpy.data.scenes.remove(scene)


def encode_picture(source, destination, *, crf=3, preset='BEST', gop=60, overwrite=False):
    """Transcode an existing picture to a new H.264 MP4 without sound."""
    with _open_video(source) as clip:
        rate = round(clip.fps)
        configure_mp4_export(clip.scene, fps=rate, fps_base=rate/clip.fps, crf=crf,
                             ffmpeg_preset=preset, gopsize=gop, with_audio=False)
        return render_sequence_scene(clip.scene,destination,expect_audio=False,overwrite=overwrite)


def _grey_png(path, values):
    def chunk(tag, data):
        return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))
    h,w = values.shape
    header = struct.pack('>IIBBBBB',w,h,8,0,0,0,0)
    pixels = np.pad(values,((0,0),(1,0))).tobytes()
    path.parent.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(prefix='.map-', dir=path.parent) as folder:
        temp = Path(folder)/'changes.png'
        temp.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',header)+
                         chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b''))
        publish(temp,path)


def _planes(rgb):
    r,g,b = rgb.astype('f4').transpose(2,0,1)
    y = .2126*r+.7152*g+.0722*b
    return np.stack((y,(b-y)/1.8556,(r-y)/1.5748))


def diff_films(a, b, *, first=0, until=None, offset=0, threshold=12, scale=.5, map_path=None, progress=None):
    """Find changed stretches and their full-size boxes. Compare A[i] to B[i-offset].

    The end is exclusive. Use scale=1 and threshold=0 for exact decoded RGB.
    A map, when requested, is a new greyscale PNG. The Render Result is updated.
    """
    if (type(first) is not int or first<0 or type(offset) is not int or first<offset or
            (until is not None and (type(until) is not int or until<=first))):
        raise ValueError('Use a nonempty range within both films')
    if not 0<=threshold<=255:
        raise ValueError('Choose a threshold between 0 and 255')
    if map_path is not None:
        map_path = _resolve_path(map_path)
        if map_path.exists() or map_path.suffix.lower()!='.png':
            raise ValueError('Choose a new PNG path for the difference map')
    with _open_video(a, scale=scale) as left, _open_video(b, scale=scale) as right:
        if (left.width,left.height)!=(right.width,right.height) or abs(left.fps-right.fps)>.001:
            raise ValueError('Video size and frame rate must agree')
        if first==0 and until is None and offset==0 and left.frames!=right.frames:
            raise ValueError('Video lengths differ. Choose an explicit range.')
        available = min(left.frames,right.frames+offset)
        stop = available if until is None else until
        if stop<=first or stop>available:
            raise ValueError('The requested range extends outside the films')
        heat, stretches, quiet = None, [], None
        for i in range(first,stop):
            x, y = left.read(i),right.read(i-offset)
            if progress:
                progress(i+1-first,stop-first)
            if threshold==0:
                change = np.max(np.abs(x.astype('i2')-y),axis=2)
            else:
                change = np.max(np.abs(_planes(x)-_planes(y)),axis=0)
            mask = change>threshold
            if map_path:
                if heat is None:
                    heat = np.zeros(change.shape, 'u4')
                heat += mask
            peak = float(change.max())
            if peak<=threshold:
                quiet = max(peak,quiet or 0.)
                continue
            rows,columns = np.flatnonzero(mask.any(1)),np.flatnonzero(mask.any(0))
            sx,sy = left.width/mask.shape[1],left.height/mask.shape[0]
            box = [floor(columns[0]*sx),floor(rows[0]*sy),
                   min(left.width,ceil((columns[-1]+1)*sx)),min(left.height,ceil((rows[-1]+1)*sy))]
            if stretches and stretches[-1]['until']==i:
                span = stretches[-1]
                box = [f(old,v) for f,old,v in zip((min,min,max,max),span['box'],box)]
            else:
                span = {'from':i,'most':0.,'pixels':0}
                stretches.append(span)
            span.update(until=i+1, most=max(peak,span['most']), pixels=span['pixels']+int(mask.sum()), box=box)
        if map_path:
            _grey_png(map_path,np.where(heat,np.minimum(255,90+heat*4),0).astype('u1'))
        return {'same':not stretches,'frames':stop-first,'stretches':stretches,
                'quiet':quiet,'checked':{'frames':stop-first}}


def _runs(flags, loop=False):
    """Return start and exclusive end. A wrapped interval ends after the last frame."""
    edges = np.flatnonzero(np.diff(np.r_[False,flags,False].astype('i1'))).tolist()
    spans = list(zip(edges[::2],edges[1::2]))
    if loop and len(spans)>1 and spans[0][0]==0 and spans[-1][1]==len(flags):
        spans = [(spans[-1][0],spans[0][1]+len(flags)),*spans[1:-1]]
    return spans


def _levels(means, fps, loop, lim):
    size = max(1,round(lim['darkWindowSeconds']*fps))
    n = len(means)
    black = [(a,b) for a,b in _runs(means<lim['blackMean'],loop)
             if b-a>=lim['blackMinSeconds']*fps]
    dark = []
    for cut in np.flatnonzero(np.abs(np.diff(means,append=means[0] if loop else means[-1]))>=lim['darkStepMin']):
        i = int(cut)
        j = (i+1)%n
        direction = 1 if means[j]<means[i] else -1
        start = j if direction==1 else i
        before = start-direction*np.arange(1,size+1)
        if not loop:
            before = before[(before>=0)&(before<n)]
        if not len(before):
            continue
        bright = float(np.median(means[before%n]))
        if abs(means[i]-means[j]) < lim['darkStepRatio']*bright:
            continue
        length = 0
        limit = bright*lim['darkRatio']
        while length<n and (loop or 0<=start+direction*length<n):
            if means[(start+direction*length)%n]>=limit:
                break
            length += 1
            if length>lim['darkMaxSeconds']*fps:
                break
        if 0<length<=lim['darkMaxSeconds']*fps:
            a = (start if direction==1 else start-length+1)%n
            if (a,a+length) not in dark:
                dark.append((a,a+length))
    return black,dark


def _labels(path):
    pattern = re.compile(rb'x264 - core |Lav[cf][0-9]+\.[0-9]+\.[0-9]+|VideoToolbox|HeadlessChrome|'
                         rb'[\\/](?:Users|home)[\\/][^\\/\0]{1,64}[\\/]')
    carry = b''
    with path.open('rb') as src:
        for chunk in iter(lambda:src.read(1024*1024),b''):
            block = carry+chunk
            if pattern.search(block):
                return True
            carry = block[-96:]
    return False


def _join_local(before, seam, after, block):
    """Compare local change at the join against nearby motion on both sides."""
    def grid(delta):
        values = np.max(delta,axis=0)
        h,w = values.shape
        data = np.pad(values,((0,-h%block),(0,-w%block)),mode='edge')
        return data.reshape(data.shape[0]//block,block,-1,block).mean((1,3))
    middle = grid(seam)
    base = np.pad(np.maximum(grid(before),grid(after)),1,mode='edge')
    nearby = np.lib.stride_tricks.sliding_window_view(base,(3,3)).max((2,3))
    return float(np.maximum(middle-nearby,0.).max())


def _still(a,b,lim):
    moving = np.abs(a-b)>lim['stillPixelDiff']
    return bool(np.max(moving.mean((1,2)))<=lim['stillPixelFraction'])


def _static_region(id, x, y, width, height, maxStep=2., maxMean=255.):
    if (not isinstance(id, str) or not id or not all(map(isfinite, (x, y, width, height, maxStep, maxMean)))
            or min(x, y, maxStep, maxMean) < 0 or min(width, height) <= 0 or x+width > 1 or y+height > 1):
        raise ValueError('Expected an id, normalized static rectangle and nonnegative limits')
    stats = dict(id=id, maxStep=0., stepFrame=0, maxMean=0., meanFrame=0)
    return (x, y, x+width, y+height), stats, maxStep, maxMean


def _motion(reader, lim, loop, metrics, issues, warnings, progress, regions=()):
    n,fps = reader.frames,reader.fps
    metrics['seconds'] = seconds = []
    metrics['staticRegions'] = [r[1] for r in regions]
    means = np.empty(n)
    changes = []
    still = np.zeros(n,dtype=bool)
    anchor = first = second = previous = prior = None
    for i in range(n):
        image = _planes(reader.read(i))
        means[i] = image[0].mean()
        elapsed = floor(i/fps)
        if not seconds or elapsed != seconds[-1]['second']:
            seconds.append(dict(second=elapsed, first=i, frames=0, maxStep=0., peakFrame=i))
        seconds[-1]['frames'] += 1
        if i==0:
            first = anchor = image
        else:
            if i==1:
                second = image
            delta = np.abs(image-previous)
            changes.append((float(delta[0].mean()),float(delta[1:].mean())))
            if changes[-1][0] > seconds[-1]['maxStep']:
                seconds[-1].update(maxStep=changes[-1][0], peakFrame=i)
            still[i] = _still(anchor,image,lim)
            if not still[i]:
                anchor = image
        h, w = image.shape[1:]
        for (x, y, right, bottom), stats, _, _ in regions:
            crop = np.s_[0, floor(y*h):ceil(bottom*h), floor(x*w):ceil(right*w)]
            mean = float(image[crop].mean())
            step = float(delta[crop].mean()) if i else 0.
            if step > stats['maxStep']:
                stats.update(maxStep=step, stepFrame=i)
            if mean > stats['maxMean']:
                stats.update(maxMean=mean, meanFrame=i)
        prior,previous = previous,image
        metrics['frames'] = i+1
        if progress:
            progress(i+1,n)
    if n<2:
        issues.append({'code':'WRONG_SHAPE','message':'At least two frames are needed for a motion check'})
        return
    for _, stats, step, mean in regions:
        if stats['maxStep'] > step:
            issues.append(dict(code='STATIC_REGION_CHANGED', id=stats['id'], frame=stats['stepFrame'],
                               measured=stats['maxStep'], required=step))
        if stats['maxMean'] > mean:
            issues.append(dict(code='BORDER_LEVEL', id=stats['id'], frame=stats['meanFrame'],
                               measured=stats['maxMean'], required=mean))
    steps = np.asarray(changes)
    metrics.update(steps=n-1, minMean=float(means.min()),meanGrey=float(means.mean()),
                   maxStepMean=float(steps[:,0].max()),ordinaryStepMean=float(np.median(steps[:,0])))
    black,dark = _levels(means,fps,loop,lim)
    for code,spans in (('BLACK',black),('DARK_FRAME',dark)):
        for start,end in spans:
            issues.append({'code':code,'frame':start,'until':end})
    if loop:
        still[0] = _still(anchor,first,lim)
        seam = np.abs(previous-first)
        join = np.array([seam[0].mean(),seam[1:].mean()])
        metrics.update(joinMeanDiff=float(join[0]),joinChromaDiff=float(join[1]))
        if n>=3:
            excess = _join_local(np.abs(previous-prior),seam,np.abs(second-first),
                                 int(lim['joinLocalBlock']))
            metrics['joinLocalExcess'] = excess
            neighbors = np.maximum(steps[0],steps[-1])
            regular = np.maximum(np.median(steps,axis=0),neighbors)
            if np.any(join>lim['joinRatio']*regular+lim['joinPad']) or excess>lim['joinLocalDiff']:
                issues.append({'code':'JOIN_JUMPS','frame':n-1,'local':excess})
        steps = np.vstack((steps,join))
    repeats = []
    for k in np.flatnonzero(np.max(steps,axis=1)<=lim['repeatMaxMean']):
        adjacent = [steps[j%len(steps),0] for j in (k-1,k+1) if loop or 0<=j<len(steps)]
        if adjacent and min(adjacent)>=lim['repeatNeighborMinMean']:
            repeats.append(int((k+1)%n))
            warnings.append({'code':'REPEATED_FRAME','frame':repeats[-1]})
    spans = _runs(still,loop)
    metrics['repeatedFrames'] = repeats
    metrics['longestStillSeconds'] = max((end-start for start,end in spans),default=0)/fps
    for start,end in spans:
        if end-start>=fps*lim['stillSeconds']:
            issues.append({'code':'STANDS_STILL','frame':(start-1)%n,'seconds':(end-start)/fps})


def audit_film(path, *, fps=None, frames=None, width=None, height=None, loop=False, sound=None,
               limits=None, progress=None, static_regions=()):
    """Inspect a local H.264 MP4 in Blender without changing the active timeline.

    Reads every picture at up to 720 px on the long side by default. MP4 colour
    declarations are checked in the container. Peak testing uses Blender's 4x
    resampler. The Render Result is updated. A repeated frame alone is a warning.
    Each static region uses id, x, y, width, height (fractions from top left),
    maxStep and optionally maxMean (display luma 0..255).
    """
    path = _resolve_path(path)
    if not path.is_file():
        raise FileNotFoundError(path)
    lim = {**FILM_LIMITS,**(limits or {})}
    if lim.keys()!=FILM_LIMITS.keys() or any(not isfinite(v) or v<0 for v in lim.values()):
        raise ValueError('Unknown or invalid film audit limits')
    if not 1<=lim['joinLocalBlock']<=256 or lim['longSide']<1:
        raise ValueError('Use positive audit dimensions and a block size of 1 to 256')
    regions = [_static_region(**r) for r in static_regions]
    target = sound if isinstance(sound,dict) else {}
    issues,warnings = [],[]
    stats = {'frames':0,'steps':0,'bytes':path.stat().st_size}
    try:
        info = _inspect_mp4_atoms(path)
        if not info['valid_ftyp'] or not info['has_avc1']:
            raise ValueError('The file is not a readable AVC MP4')
        if not info.get('bt709_limited'):
            issues.append({'code':'COLOUR_TAGS','message':'Expected limited-range BT.709 container tags'})
        with _open_video(path,long_side=lim['longSide']) as movie:
            stats.update(width=movie.width,height=movie.height,fps=movie.fps)
            for field,expected,actual in (('width',width,movie.width),('height',height,movie.height),
                                          ('frames',frames,movie.frames),('fps',fps,movie.fps)):
                tolerance = lim['fpsTolerance'] if field=='fps' else 0
                if expected is not None and abs(expected-actual)>tolerance:
                    issues.append({'code':'WRONG_SHAPE','id':field,'measured':actual,'required':expected})
            tags = set(movie.tags)-{'major_brand','minor_version','compatible_brands'}
            if tags or _labels(path):
                issues.append({'code':'NAMES_A_TOOL','tags':sorted(tags)})
            _motion(movie,lim,loop,stats,issues,warnings,progress,regions)
        if (sound or isinstance(sound,dict)) and not info['has_mp4a']:
            issues.append({'code':'SOUND_SHAPE','message':'Missing AAC sound'})
        if info['has_mp4a']:
            result = measure_audio_file(path,oversample='peak' in target)
            rate = result['samplerate']
            delta = abs(result['samples']-round(movie.frames*rate/movie.fps))
            stats.update(samples=result['samples'],sampleRate=rate,channels=result['channels'],
                         lufs=result['lufs'],peak=result['peak_4x_dbfs'])
            if delta>lim['soundSampleDiff'] or rate!=target.get('sample_rate',rate) or result['channels']!=target.get('channels',result['channels']):
                issues.append({'code':'SOUND_SHAPE','difference_samples':delta})
            if 'lufs' in target:
                low,high = target['lufs']
                if stats['lufs'] is None or not low<=stats['lufs']<=high:
                    issues.append({'code':'SOUND_LEVEL','id':'lufs','measured':stats['lufs']})
            if 'peak' in target and (not isfinite(stats['peak']) or stats['peak']>target['peak']):
                issues.append({'code':'SOUND_LEVEL','id':'peak','measured':stats['peak']})
    except (OSError,RuntimeError,ValueError,IndexError,struct.error) as error:
        issues.append({'code':'DECODE_ERROR','message':str(error)})
    checked = {k:stats[k] for k in ('frames','steps','bytes')}
    return {'ok':not issues and min(checked.values())>0,'checked':checked,'metrics':stats,
            'violations':issues,'warnings':warnings}
