# SPDX-License-Identifier: GPL-3.0-or-later
"""Finish a freshly rendered, non-fragmented Blender MP4 before it becomes visible.

Only the leading encoder message may shorten sample one. All other media
positions, decode times and priming stay intact. This is limited to the native
exporter's layout.
"""
from dataclasses import dataclass
from pathlib import Path
import re

_X264_USER_DATA = bytes.fromhex('dc45e9bde6d948b7962cd820d923eeef')


@dataclass(frozen=True)
class _Box:
    tag: bytes
    start: int
    body: int
    end: int


def _read(stream, pos, size):
    stream.seek(pos)
    data=stream.read(size)
    if len(data)!=size:
        raise ValueError('Truncated MP4 structure')
    return data


def _uint(stream, pos, size=4):
    return int.from_bytes(_read(stream,pos,size),'big')


def _boxes(stream,start,end):
    pos=start
    while pos<end:
        if end-pos<8:
            raise ValueError('Truncated MP4 box header')
        size=_uint(stream,pos)
        tag=_read(stream,pos+4,4)
        body=pos+8
        if size==1:
            size=_uint(stream,pos+8,8)
            body+=8
        elif not size:
            size=end-pos
        if pos+size<body or pos+size>end:
            raise ValueError(f'Invalid MP4 box {tag!r}')
        yield _Box(tag,pos,body,pos+size)
        pos+=size


def _find(stream,box,*tags):
    for tag in tags:
        if not box:
            return None
        offset=4 if box.tag==b'meta' else 0
        box=next((entry for entry in _boxes(stream,box.body+offset,box.end) if entry.tag==tag),None)
    return box


def _duration(stream,box):
    version=_uint(stream,box.body,1)
    if version not in (0,1):
        raise ValueError('Unknown MP4 time format')
    size=4 if not version else 8
    pos=box.body+4+2*size+(8 if box.tag==b'tkhd' else 4)
    if pos+size>box.end:
        raise ValueError('Incomplete MP4 time field')
    return pos,size,_uint(stream,pos,size)


def _first_packet(stream,track,media):
    table=_find(stream,track,b'mdia',b'minf',b'stbl')
    offsets=_find(stream,table,b'stco') or _find(stream,table,b'co64')
    sizes=_find(stream,table,b'stsz')
    if not offsets or not sizes or not _uint(stream,offsets.body+4) or not _uint(stream,sizes.body+8):
        return None,b''
    start=_uint(stream,offsets.body+8,4 if offsets.tag==b'stco' else 8)
    count=_uint(stream,sizes.body+4) or _uint(stream,sizes.body+12)
    if not any(m.body<=start and start+count<=m.end for m in media):
        raise ValueError('First sample is outside the exported media')
    return start,_read(stream,start,min(count,131072))


def _encoder_unit(packet):
    # A standalone x264 version message is the only SEI eligible for removal.
    pos=0
    while pos+5<=len(packet):
        size=int.from_bytes(packet[pos:pos+4],'big')
        pos+=4
        if not size or pos+size>len(packet):
            return
        unit=packet[pos:pos+size]
        if unit[:2]==b'\x06\x05' and unit[-1:]==b'\x80':
            i=2
            length=0
            while i<size:
                length+=unit[i]
                i+=1
                if unit[i-1]!=255:
                    break
            if unit[i:].startswith(_X264_USER_DATA + b'x264 - core '):
                if i+length+1!=len(unit):
                    raise ValueError('Cannot isolate version label from other H.264 messages')
                return pos-4, size+4
        pos+=size


def _video_edits(stream,track,start,packet):
    unit = _encoder_unit(packet)
    if not unit:
        if b'x264 - core ' in packet:
            raise ValueError('Unexpected movie version message')
        return
    before, remove = unit
    table = _find(stream, track, b'mdia', b'minf', b'stbl')
    offsets = _find(stream,table,b'stco') or _find(stream,table,b'co64')
    sizes = _find(stream,table,b'stsz')
    width = 4 if offsets.tag == b'stco' else 8
    if offsets.body+8+width>offsets.end or sizes.body+12>sizes.end:
        raise ValueError('Truncated video sample table')
    count = _uint(stream,sizes.body+8)
    fixed = _uint(stream,sizes.body+4)
    if (fixed and count!=1) or (not fixed and sizes.body+16>sizes.end):
        raise ValueError('Unexpected fixed-size video samples')
    field = sizes.body + (4 if fixed else 12)
    length = _uint(stream,field)
    if before+remove>=length or start+remove>=1<<(8*width):
        raise ValueError('Cannot remove label safely from first video sample')
    # Advance the first chunk and shorten the first sample by the same amount.
    # This leaves no filler in the video stream. Preserve any preceding units
    # by sliding them forward into the gap. All later samples stay in place.
    yield offsets.body+8, (start+remove).to_bytes(width,'big')
    yield field, (length-remove).to_bytes(4,'big')
    yield start, bytes(remove)+packet[:before]


def _audio_edits(packet):
    # The AAC encoder's ID_FIL string is byte-aligned inside a fill extension.
    if len(packet)<5 or packet[0]>>5 != 6:
        return
    length=(packet[0]>>1)&15
    start=2
    if length==15:
        length=14+((packet[0]&1)<<7)+(packet[1]>>1)
        start=3
    if length<3 or packet[start-2]&1 or packet[start-1]:
        return
    label=packet[start:start+length-2]
    if len(label)==length-2 and re.fullmatch(rb'Lavc[0-9]+\.[0-9]+\.[0-9]+',label):
        yield start,bytes(len(label))


def _padding_edits(stream,movie,video,audio):
    """End the audio presentation at the picture cut, retaining the AAC priming offset."""
    mvhd=_find(stream,movie,b'mvhd')
    tkhd_v,tkhd_a=_find(stream,video,b'tkhd'),_find(stream,audio,b'tkhd')
    elst=_find(stream,audio,b'edts',b'elst')
    mdhd=_find(stream,audio,b'mdia',b'mdhd')
    vmdhd=_find(stream,video,b'mdia',b'mdhd')
    stts=_find(stream,audio,b'mdia',b'minf',b'stbl',b'stts')
    if not all((mvhd,tkhd_v,tkhd_a,elst,mdhd,vmdhd,stts)) or _uint(stream,elst.body+4)!=1:
        return
    movie_pos,msize,duration=_duration(stream,mvhd)
    _,_,picture=_duration(stream,tkhd_v)
    sound_pos,ssize,sound=_duration(stream,tkhd_a)
    audio_pos,audio_size,samples=_duration(stream,mdhd)
    video_pos,_,video_ticks=_duration(stream,vmdhd)
    video_rate=_uint(stream,video_pos-4)
    tick_rate=_uint(stream,movie_pos-4)
    rate=_uint(stream,audio_pos-4)
    version=_uint(stream,elst.body,1)
    entry_size=4 if version==0 else 8
    edit_pos=elst.body+8
    if version>1 or elst.end-edit_pos!=2*entry_size+4 or not tick_rate or not rate or not video_rate:
        return
    if not 0<=picture*video_rate-video_ticks*tick_rate<video_rate:
        return
    # Blender derives some packet times from a fractional clock. Its AAC-LC
    # table may contain 1023 or 1025 ticks at a rounding boundary. Reconcile
    # the time and sample-count tables instead of assuming a single run.
    if stts.end-stts.body < 16 or stts.end-stts.body!=8+8*_uint(stream,stts.body+4):
        return
    sizes=_find(stream,audio,b'mdia',b'minf',b'stbl',b'stsz')
    fmt=_find(stream,audio,b'mdia',b'minf',b'stbl',b'stsd')
    if (not sizes or sizes.end-sizes.body<12 or not fmt or fmt.end-fmt.body<16 or
            _read(stream,fmt.body+12,4)!=b'mp4a'):
        return
    packets = ticks = 0
    rounded = []
    for pos in range(stts.body+8, stts.end, 8):
        count,step=_uint(stream,pos),_uint(stream,pos+4)
        if not count or abs(step-1024)>1:
            return
        if step!=1024:
            rounded.append(pos+4)
        ticks+=count*step
        packets+=count
        if abs(ticks-packets*1024)>1:
            return
    if ticks!=samples or packets!=_uint(stream,sizes.body+8):
        return
    play=_uint(stream,edit_pos,entry_size)
    offset=_uint(stream,edit_pos+entry_size,entry_size)
    speed=_uint(stream,edit_pos+2*entry_size)
    if not (0<picture<=play<=sound==duration and speed==65536 and offset==1024 and offset<=samples):
        return
    if abs(play*rate - (samples-offset)*tick_rate)>=rate:
        return
    excess=(packets*1024-offset)*tick_rate-picture*rate
    if not (0<=excess<=1024*tick_rate and (duration-picture)*rate<=1024*tick_rate+rate):
        return
    # Preserve every encoded sample. A one-tick error in the final packet's
    # start can otherwise add a sample to a full decode despite an exact edit.
    for pos in rounded:
        yield pos, (1024).to_bytes(4,'big')
    if ticks!=packets*1024:
        yield audio_pos, (packets*1024).to_bytes(audio_size,'big')
    for pos,width,value in ((movie_pos,msize,duration),(sound_pos,ssize,sound),(edit_pos,entry_size,play)):
        if value!=picture:
            yield pos,picture.to_bytes(width,'big')


def finish_export(path):
    """Process only the private temporary file just written by the sequence renderer."""
    path=Path(path)
    edits=[]
    with path.open('r+b') as stream:
        top=list(_boxes(stream,0,path.stat().st_size))
        movie,=[box for box in top if box.tag==b'moov']
        media=[box for box in top if box.tag==b'mdat']
        tracks={}
        for box in _boxes(stream,movie.body,movie.end):
            if box.tag==b'udta':
                ilst=_find(stream,box,b'meta',b'ilst')
                label=_find(stream,ilst,b'\xa9too',b'data')
                if label and 8<label.end-label.body<100:
                    value=_read(stream,label.body+8,label.end-label.body-8)
                    if re.fullmatch(rb'Lavf[0-9]+\.[0-9]+\.[0-9]+',value):
                        tag=_find(stream,ilst,b'\xa9too')
                        if tag.body==tag.start+8 and tag.end==label.end and tag.body==label.start:
                            edits.append((tag.start+4,b'free'+bytes(tag.end-tag.body)))
            elif box.tag==b'trak':
                handler=_find(stream,box,b'mdia',b'hdlr')
                if not handler:
                    raise ValueError('Missing MP4 track handler')
                kind=_read(stream,handler.body+8,4)
                if kind in tracks or kind not in (b'vide',b'soun'):
                    raise ValueError('Unexpected track layout in rendered MP4')
                tracks[kind]=box
                start,packet=_first_packet(stream,box,media)
                if not packet:
                    raise ValueError('Missing first MP4 sample')
                if kind==b'vide':
                    edits.extend(_video_edits(stream,box,start,packet))
                else:
                    edits.extend((start+pos,data) for pos,data in _audio_edits(packet))
        if b'vide' not in tracks or not media:
            raise ValueError('Missing video data')
        if b'soun' in tracks:
            edits.extend(_padding_edits(stream,movie,tracks[b'vide'],tracks[b'soun']))
        for pos,data in edits:
            stream.seek(pos)
            stream.write(data)
    return len(edits)
