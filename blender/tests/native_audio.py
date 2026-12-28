# SPDX-License-Identifier: MIT
"""Blender IIR agreement, loudness gate behavior, stereo, trimming and peak measurement."""
from pathlib import Path
import sys
import numpy as np
from time import perf_counter

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from nengine.engine.audio import mix
from nengine.ui.output.audio import _loudness,_oversampled_peak,measure_audio_file

for sample_rate,channels in ((44100,1),(48000,2),(96000,2)):
    t=np.arange(sample_rate,dtype='f8')/sample_rate
    pcm=np.column_stack([.26*np.sin((600+120*c)*t*2*np.pi)+.04*np.cos((175+40*c)*t*2*np.pi)
                         for c in range(channels)]).astype('f4')
    pcm[:sample_rate//5]=0.
    start=perf_counter()
    target=mix.integratedLoudness([wave.tolist() for wave in pcm.T],sample_rate)
    split=perf_counter()
    measured=_loudness(pcm,sample_rate)
    end=perf_counter()
    assert abs(target-measured)<.01,(target,measured)
    peak=_oversampled_peak(pcm,sample_rate)
    assert .25<peak<.45,peak
    print('PASS',sample_rate,channels,'error',round(abs(target-measured),6),'seconds',round(split-start,4),
          round(end-split,4),'peak',round(peak,4),flush=True)
assert _loudness(np.zeros((48000,2),'f4'),48000)==-float('inf')
test=np.zeros((48000*11,2),'f4')
test[480000,1]=.8
assert _oversampled_peak(test,48000)>.65
print('PASS gate and block boundary')
if '--' in sys.argv and sys.argv.index('--')+1<len(sys.argv):
    path=Path(sys.argv[-1])
    result=measure_audio_file(path,oversample=True)
    assert result['samples']==9600 and result['channels']==2
    print('PASS compressed presentation duration')
