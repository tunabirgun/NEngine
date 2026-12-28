# SPDX-License-Identifier: MIT
"""Exercise picture-preserving soundtrack exchange with local synthetic media."""
from pathlib import Path
import sys
import struct
import numpy as np
import bpy
import aud

sys.path.insert(0,str(Path(__file__).resolve().parent))
from output_test import make_png,make_wav,output
from nengine.ui.output.soundtrack import _Track

root=Path(sys.argv[sys.argv.index('--')+1]).resolve()/'soundtrack'
root.mkdir(parents=True,exist_ok=False)
bpy.ops.wm.read_factory_settings(use_empty=True)
base=bpy.context.scene
base.frame_set(5)
original=set(bpy.data.scenes)


def samples(path,kind):
    with path.open('rb') as f:
        t=_Track(f,kind)
        for _,_,_,pos,n in t.packets():
            f.seek(pos)
            yield f.read(n)


def refused(*args,**kwargs):
    try:
        output.replace_soundtrack(*args,**kwargs)
    except (ValueError,FileExistsError):
        return
    raise AssertionError(args)


for rate,n,with_audio in ((24,12,False),(30,18,True),(60,12,True),(60,4,False)):
    case=root/f'{rate}_{n}'
    frames=[make_png(case/f'{i:04d}.png',80,48,(30+8*i,128,220-6*i)) for i in range(n)]
    audio=make_wav(case/'original.wav',n/rate,freq_l=220.,freq_r=450.) if with_audio else None
    src=case/'original.mp4'
    output.assemble_png_wav_mp4(frames,audio,src,fps=rate)
    old=src.read_bytes()
    replacement=make_wav(case/'new.wav',n/rate+.25,freq_l=970.,freq_r=1200.,lead_silence_sec=.25)
    wavbytes=replacement.read_bytes()
    out=case/'replaced.mp4'
    result=output.replace_soundtrack(src,replacement,out,start=.25)
    assert result['frames']==n and result['verification']['ok']
    expected=list(samples(src,b'vide'))
    assert len(expected)==n and expected==list(samples(out,b'vide'))
    assert output.diff_films(src,out,threshold=0,scale=1)['same']
    pcm=aud.Sound.file(str(out)).data()
    assert float(np.abs(pcm[:50]).max())>.1
    if with_audio:
        initial=aud.Sound.file(str(src)).data()
        assert np.max(np.abs(initial[:1024]-pcm[:1024]))>.05
    twin=case/'copied.mp4'
    again=output.replace_soundtrack(src,out,twin,copy_audio=True)
    assert list(samples(out,b'soun'))==list(samples(twin,b'soun'))
    assert expected==list(samples(twin,b'vide'))
    refused(src,replacement,out,start=.25)
    refused(src,replacement,src,overwrite=True)
    refused(src,replacement,case/'bad.mp4',start=.5)
    assert not (case/'bad.mp4').exists() and not list(case.glob('.sound-*'))
    assert src.read_bytes()==old and replacement.read_bytes()==wavbytes
    assert bpy.context.scene==base and base.frame_current==5 and set(bpy.data.scenes)==original
    assert not bpy.data.sounds
    print('PASS changed WAV and copied AAC',rate,n,with_audio,len(expected),flush=True)

mismatch=root/'mismatch.mp4'
refused(root/'24_12/original.mp4',root/'30_18/replaced.mp4',mismatch,copy_audio=True)
assert not mismatch.exists() and not list(root.glob('.sound-*'))
print('PASS refused mismatched duration')
