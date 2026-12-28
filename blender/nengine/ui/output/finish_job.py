# SPDX-License-Identifier: GPL-3.0-or-later
"""Run optional film checks or sound replacement in the current Blender installation."""
import json
from math import isfinite
from pathlib import Path

import bpy

from ...checks.reports import write_report
from ...job import Job, Refused
from .. import perform, work
from .assembly import _resolve_path
from .files import publish
from .film import audit_film, diff_films
from .soundtrack import replace_soundtrack

def _count(n, noun):
    return f"{n} {noun}" if n == 1 else f"{n} {noun}s"


COMMANDS = (
    ('CHECK','Check Film','Inspect every frame for flashes, freezes and delivery issues'),
    ('COMPARE','Compare Films','Locate changed frames and their bounds in two matching movies'),
    ('SOUND','Replace Soundtrack','Write a new MP4 using the original picture and a stereo WAV'),
)


def process(inputs, part, parts, folder, say):
    command = inputs['command']
    picture = inputs['picture']
    if command=='SOUND':
        say('Preparing soundtrack')
        replace_soundtrack(picture,inputs['mix'],folder/'movie.mp4')
        return
    lines = [Path(picture).name]
    if command=='CHECK':
        title = 'Checking film'
        say(title)
        report = audit_film(picture,loop=inputs['loop'],progress=lambda at,of:say(title,at=at,of=of))
        m = report['metrics']
        headline = ', '.join((_count(m['frames'],'frame'), _count(len(report['violations']),'issue'),
                              _count(len(report['warnings']),'warning')))
        lines.append(headline)
        if 'width' in m:
            lines.append(f"{m['width']} × {m['height']} at {m['fps']:g} fps")
        if 'samples' in m:
            lines.append(f"{m['channels']} channels, {m['sampleRate']} Hz, {m['samples']} samples")
            if m.get('lufs') is not None and isfinite(m['lufs']):
                lines.append(f"{m['lufs']:.2f} LUFS integrated")
        for level in ('violations','warnings'):
            for item in report[level]:
                label = item['code'].replace('_',' ').title()
                if 'frame' in item:
                    label += f" at frame {item['frame']+1}"
                if 'id' in item:
                    label += ' ('+item['id']+')'
                if 'required' in item:
                    label += f"  Expected {item['required']}, measured {item.get('measured')}"
                lines.append(label)
                if 'message' in item:
                    lines.append(item['message'])
        ok = report['ok']
    else:
        say('Comparing films')
        report = diff_films(picture,inputs['other'],scale=1.,threshold=inputs['threshold'],
                            progress=lambda at,of:say('Comparing films',at=at,of=of))
        ok = report['same']
        headline = ', '.join((_count(report['frames'],'frame'), _count(len(report['stretches']),'changed interval')))
        lines.extend([Path(inputs['other']).name,headline,'Pixel bounds start at the upper left.'])
        for span in report['stretches']:
            a,b = span['from']+1,span['until']
            lines.append(f"Frames {a}–{b}   Peak change {span['most']:.1f}   Bounds {span['box']}")
    (folder/'report.json').write_text(json.dumps([headline,ok,'\n'.join(lines)]),encoding='utf-8')


class NENGINE_OT_finish_film(perform.Runs,bpy.types.Operator):
    """Run the selected task privately in Blender. Press Escape to cancel"""
    bl_idname = 'nengine.finish_film'
    bl_label = 'Process Film'

    @classmethod
    def fits(cls,context):
        return context.scene is not None and work.running is None

    def begin(self,context):
        def source(value, label):
            if not value.strip() or not _resolve_path(value).is_file():
                raise Refused('Choose a local '+label)
            return str(_resolve_path(value))
        cfg = context.scene.ne_output
        cmd = cfg.film_task
        details = dict(command=cmd,picture=source(cfg.film_input,'MP4 file'),loop=cfg.film_loop)
        if cmd=='COMPARE':
            details.update(other=source(cfg.film_other,'second MP4 file'),threshold=cfg.film_threshold)
        if cmd=='SOUND':
            details.update(mix=source(cfg.sequence_audio_path,'stereo WAV file'))
            if not cfg.film_destination.strip():
                raise Refused('Choose a new output MP4')
            out = _resolve_path(cfg.film_destination)
            if out.exists() or out.is_symlink() or out.suffix.lower()!='.mp4':
                raise Refused('Choose an unused MP4 path')
            details['destination'] = str(out)
        job = Job([('ui.output.finish_job:process',1)],details)
        job.scene_id = context.scene.session_uid
        return job

    def put(self,context,job):
        try:
            if context.scene.session_uid!=job.scene_id:
                raise Refused('The active scene changed. Run the tool in the intended scene.')
            if job.inputs['command']=='SOUND':
                target = Path(job.inputs['destination'])
                target.parent.mkdir(parents=True,exist_ok=True)
                publish(job.folder/'movie.mp4',target)
                self.report({'INFO'},'Saved '+target.name)
                return
            headline,ok,text = json.loads((job.folder/'report.json').read_text(encoding='utf-8'))
            title = 'Film Comparison' if job.inputs['command']=='COMPARE' else 'Film Check'
            name = write_report(context.scene,title,'ne_last_film_'+job.inputs['command'],text)
            self.report({'INFO' if ok else 'WARNING'},headline+'. Open '+name+' in the Text Editor.')
        except (OSError,ValueError) as error:
            raise Refused(str(error)) from error
        finally:
            job.close()
