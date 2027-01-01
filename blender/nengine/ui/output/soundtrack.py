# SPDX-License-Identifier: GPL-3.0-or-later
"""Change sound on a native H.264 take without re-encoding a single picture."""
from heapq import merge
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import wave

import bpy

from .assembly import (_configure_vse_color_passthrough, _remove_scene_safely,
                       _resolve_path, _same_file, inspect_wav, render_sequence_scene,
                       verify_rendered_mp4)
from .files import publish
from .formats import configure_mp4_export
from .movie import _boxes, _duration, _find, _read, _uint, finish_export


def _audio_carrier(wav, path, *, frames, fps, fps_base=1.0, bitrate=320, verify=True):
    """Encode the complete sound without decoding or re-encoding the full picture."""
    wav = _resolve_path(wav)
    source = inspect_wav(wav)
    if source['samplerate']!=48000 or source['channels']!=2:
        raise ValueError('Choose a stereo WAV at 48 kHz')
    if abs(source['nframes']-round(frames*48000*fps_base/fps))>1:
        raise ValueError('The new WAV must match the duration of the picture')
    sounds = set(bpy.data.sounds)
    scene = bpy.data.scenes.new('Soundtrack')
    try:
        configure_mp4_export(scene, fps=fps, fps_base=fps_base, with_audio=True,
                             audio_bitrate=bitrate, ffmpeg_preset='GOOD')
        _configure_vse_color_passthrough(scene)
        scene.frame_start, scene.frame_end, scene.frame_step = 1, frames, 1
        scene.render.resolution_x = scene.render.resolution_y = 16
        scene.render.resolution_percentage = 100
        scene.use_audio = True
        scene.audio_volume = 1.
        strips = scene.sequence_editor_create().strips
        strips.new_effect(name='Timing', type='COLOR', channel=1, frame_start=1,
                          length=frames).color = (0.,0.,0.)
        track = strips.new_sound(name='Sound', filepath=str(wav), channel=2, frame_start=1)
        track.sound_offset, track.left_handle_offset, track.volume, track.pan = 0.,0.,1.,0.
        return render_sequence_scene(scene, path, expect_audio=True, verify=verify, overwrite=False)
    finally:
        _remove_scene_safely(scene,sounds)


def _atom(tag, body):
    return struct.pack('>I4s',8+len(body),tag)+body


def _entries(file, box, fmt, header=8):
    if not box or box.end < box.body+header:
        raise ValueError('Missing MP4 table')
    n = _uint(file,box.body+header-4)
    size = struct.calcsize(fmt)*n
    if not 0<n<=4000000 or box.end-box.body-header!=size:
        raise ValueError('Unsupported MP4 table length')
    return struct.iter_unpack(fmt, _read(file,box.body+header,size))


class _Track:
    """Validated, constant-rate sample table from a non-fragmented Blender MP4."""
    def __init__(self, file, kind):
        self.file = file
        top = list(_boxes(file,0,file.seek(0,2)))
        if any(b.tag not in (b'ftyp',b'moov',b'free',b'mdat') for b in top):
            raise ValueError('Choose a non-fragmented Blender export')
        self.media, = [b for b in top if b.tag==b'mdat']
        self.ftyp, = [b for b in top if b.tag==b'ftyp']
        moov, = [b for b in top if b.tag==b'moov']
        self.movie = _find(file,moov,b'mvhd')
        if not self.movie or moov.end-moov.start>128*1024*1024:
            raise ValueError('Invalid movie header')
        movie_pos,_,_ = _duration(file,self.movie)
        self.movie_rate = _uint(file,movie_pos-4)
        self.track, = [tr for tr in _boxes(file,moov.body,moov.end) if tr.tag==b'trak'
                       and _read(file,_find(file,tr,b'mdia',b'hdlr').body+8,4)==kind]
        tkhd = _find(file,self.track,b'tkhd')
        if not tkhd or tkhd.end-tkhd.body<84:
            raise ValueError('Missing track header')
        pos,_,self.duration = _duration(file,tkhd)
        self.number = _uint(file,pos-8)
        self.width = _uint(file,tkhd.end-8)>>16
        self.height = _uint(file,tkhd.end-4)>>16
        self.audio = kind==b'soun'
        if self.number != (2 if self.audio else 1):
            raise ValueError('Unexpected Blender track identifier')
        mdhd = _find(file,self.track,b'mdia',b'mdhd')
        pos,_,ticks = _duration(file,mdhd)
        self.rate = _uint(file,pos-4)
        self.stbl = _find(file,self.track,b'mdia',b'minf',b'stbl')
        desc = _find(file,self.stbl,b'stsd')
        if not desc or desc.end-desc.body<16 or _uint(file,desc.body+4)!=1:
            raise ValueError('Expected one sample description')
        codec = _read(file,desc.body+12,4)
        if codec!=(b'mp4a' if self.audio else b'avc1'):
            raise ValueError('Choose a NoeticEngine H.264 export and an AAC soundtrack')
        clock = set()
        self.count = 0
        for count,step in _entries(file,_find(file,self.stbl,b'stts'),'>II'):
            self.count += count
            clock.add(step)
        if len(clock)!=1 or not self.rate or not self.movie_rate:
            raise ValueError('Only constant-rate Blender exports can exchange soundtracks')
        self.step, = clock
        if (self.step<=0 or ticks!=self.step*self.count or not 0<self.count<=4000000 or
                (self.audio and (self.step!=1024 or self.rate!=48000))):
            raise ValueError('Unsupported sample clock')
        if not self.audio and abs(self.duration*self.rate - ticks*self.movie_rate)>self.rate:
            raise ValueError('Edited picture times require a fresh sequence render')
        self.offsets = bytearray()

    def data(self, atom):
        return _read(self.file,atom.start,atom.end-atom.start)

    def packets(self):
        f,tab = self.file,self.stbl
        chunks = _find(f,tab,b'stco') or _find(f,tab,b'co64')
        sizes = _find(f,tab,b'stsz')
        if not chunks or not sizes or sizes.end-sizes.body<12 or _uint(f,sizes.body+8)!=self.count:
            raise ValueError('Incomplete MP4 chunk index')
        offsets = _entries(f,chunks,'>I' if chunks.tag==b'stco' else '>Q')
        rules = iter(_entries(f,_find(f,tab,b'stsc'),'>III'))
        rule = next(rules,None)
        fixed = _uint(f,sizes.body+4)
        lengths = None if fixed else _entries(f,sizes,'>I',12)
        start,run = 0,0
        lower = self.media.body
        for index,(pos,) in enumerate(offsets,1):
            if rule and index==rule[0]:
                _,run,description = rule
                if description!=1:
                    raise ValueError('Changed MP4 sample description')
                rule = next(rules,None)
            if pos<lower or not run or start+run>self.count:
                raise ValueError('Invalid MP4 chunk')
            for i in range(start,start+run):
                size = fixed or next(lengths)[0]
                if not size or pos+size>self.media.end:
                    raise ValueError('MP4 sample lies outside media')
                timestamp = (i-int(self.audio))*self.step/self.rate
                yield timestamp, self.number, self, pos, size
                pos += size
            lower = pos
            start += run
        if start!=self.count or rule:
            raise ValueError('Incomplete MP4 sample sequence')

    def header(self):
        if len(self.offsets)!=8*self.count:
            raise ValueError('Incomplete MP4 packet copy')
        def build(box):
            content = bytearray()
            for entry in _boxes(self.file,box.body,box.end):
                if entry.tag in (b'mdia',b'minf',b'stbl'):
                    content.extend(build(entry))
                elif entry.tag in (b'stco',b'co64'):
                    content.extend(_atom(b'co64',struct.pack('>II',0,self.count)+self.offsets))
                elif entry.tag==b'stsc':
                    content.extend(_atom(b'stsc',struct.pack('>IIIII',0,1,1,1,1)))
                elif entry.tag in (b'udta',b'meta',b'tref',b'saiz',b'saio',b'senc'):
                    raise ValueError('This soundtrack operation requires a plain Blender export')
                else:
                    content.extend(self.data(entry))
            return _atom(box.tag,content)
        return build(self.track)


def _combine(video, audio, path):
    if (video.movie_rate,video.duration)!=(audio.movie_rate,audio.duration):
        raise ValueError('Movie and soundtrack presentation times differ')
    with path.open('xb') as dst:
        dst.write(video.data(video.ftyp))
        start = dst.tell()
        dst.write(struct.pack('>I4sQ',1,b'mdat',0))
        for _,_,track,pos,size in merge(video.packets(),audio.packets()):
            track.offsets.extend(struct.pack('>Q',dst.tell()))
            while size:
                length = min(size,2*1024*1024)
                dst.write(_read(track.file,pos,length))
                pos += length
                size -= length
        end = dst.tell()
        dst.seek(start+8)
        dst.write(struct.pack('>Q',end-start))
        dst.seek(end)
        dst.write(_atom(b'moov',audio.data(audio.movie)+video.header()+audio.header()))
    finish_export(path)


def _window(source, path, start, count):
    info = inspect_wav(source)
    offset = round(start*info['samplerate'])
    if offset<0 or info['nframes']<offset+count:
        raise ValueError('The replacement mix is too short for this interval')
    if offset==0 and info['nframes']==count:
        return source
    with wave.open(str(source),'rb') as src, wave.open(str(path),'wb') as dst:
        src.setpos(offset)
        dst.setparams(src.getparams())
        while count:
            n = min(count,48000)
            block = src.readframes(n)
            if len(block)!=n*info['channels']*info['sampwidth']:
                raise ValueError('Truncated WAV')
            dst.writeframesraw(block)
            count -= n
    return path


def replace_soundtrack(video_path, audio_path, output_path, *, start=0., bitrate=320,
                       copy_audio=False, overwrite=False):
    """Retain the picture packets of a native export and replace only its audio.

    Use a stereo 48 kHz WAV or, with copy_audio=True, another native AAC movie
    of the same duration. The optional start is in seconds within the WAV.
    """
    video_path, audio_path, target = map(_resolve_path, (video_path,audio_path,output_path))
    if target.suffix.lower()!='.mp4' or any(_same_file(target,p) for p in (video_path,audio_path)):
        raise ValueError('Choose a separate MP4 output path')
    if target.exists() and not overwrite:
        raise FileExistsError(target)
    if start<0 or (copy_audio and start!=0):
        raise ValueError('Use a nonnegative offset for WAV input only')
    target.parent.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(prefix='.sound-',dir=target.parent) as temp:
        folder = Path(temp)
        part = folder/'with_sound.mp4'
        with video_path.open('rb') as image:
            v = _Track(image,b'vide')
            fps = v.rate/v.step
            if not copy_audio:
                wav = _window(audio_path,folder/'audio.wav',start,round(v.count*48000/fps))
                audio_path = folder/'audio.mp4'
                _audio_carrier(wav,audio_path,frames=v.count,fps=round(fps),
                               fps_base=round(fps)/fps,bitrate=bitrate)
            with audio_path.open('rb') as audio:
                _combine(v,_Track(audio,b'soun'),part)
        check = verify_rendered_mp4(part,expected_width=v.width,expected_height=v.height,
                                   expected_frames=v.count,expected_fps=fps,expect_audio=True)
        if not check['ok']:
            raise ValueError(' '.join(check['errors']))
        publish(part,target,overwrite)
    return {'output':str(target),'frames':v.count,'bytes':target.stat().st_size,'verification':check}
