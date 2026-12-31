# SPDX-License-Identifier: GPL-3.0-or-later
"""The engine's gates on the open scene. Background Blenders open a copy of the file, and each looks at a share of the frames."""
import json
import re

import bpy
import numpy as np

from ..job import Job, Refused, processes
from .missing import missing

SHARED = 'bodies', 'hair', 'footwear'  # look at every frame alone and at the way to the next one; the others need all frames
STEP = 0.5  # frames; the middle between two frames is looked at too
TITLE = 'Movement Check'


# In the background

def look(inputs, part, parts, folder, say):
    from ..engine.js import Obj
    from ..engine.validation.scene_gates import SCENE_GATES, auditScene
    from .stage import Stage
    file = str(folder/'scene.blend')
    if bpy.data.filepath != file:  # A worker that takes another part has the copy open already.
        bpy.ops.wm.open_mainfile(filepath=file, load_ui=False, use_scripts=inputs['scripts'])
    scene = bpy.data.scenes[inputs['scene']]
    bpy.context.window.scene = scene
    stage, first, last = Stage(scene), inputs['first'], inputs['last']
    edges = np.round(np.linspace(0, (last-first)/STEP, parts+1)).astype(int)
    found, gates, seen, share = [], [], set(), (first+STEP*np.arange(edges[part], edges[part+1]+1)).tolist()

    def show(frame, *_):
        seen.add(frame)
        say('Checking the movement', min(len(seen), len(share)), len(share))
        stage.show(frame)

    def judge(frames, wanted):
        report = auditScene(Obj(root=stage.root, figures=[p.figure for p in stage.people], evalFrame=show, frames=frames,
                                fps=scene.render.fps/scene.render.fps_base), Obj(gates=wanted))
        gates.extend((g.name, g.state, g.why or '') for g in report.gates)
        for gate in report.gates:
            raws = gate.report.violations or [] if gate.report else []
            for k, one in enumerate(gate.findings or []):
                raw = raws[k] if len(raws) == len(gate.findings) else Obj()
                start = next((v for v in (raw['from'], one.frame) if isinstance(v, (int, float))), None)
                found.append(dict(gate=gate.name, code=one.code, who=one.id, parts=[str(raw[n] or '') for n in ('partA', 'with', 'partB')],
                                  first=start, last=one.until if start is not None else None, text=one.message,
                                  size=one.measured if isinstance(one.measured, (int, float)) else 0))
        found.extend(dict(gate=v.gate, code=v.code, who=v.id, parts=[], first=None, last=None, text=v.message, size=0)
                     for v in report.violations if v.code == 'GATE_BLIND')

    judge(share, [g for g in SCENE_GATES if g.name in SHARED])
    if part == 0:
        judge(list(range(first, last+1)), [g for g in SCENE_GATES if g.name not in SHARED])
    (folder/f'found_{part}.json').write_text(json.dumps(dict(found=found, gates=gates)), encoding='utf-8')


def joined(found):
    """One entry for a fault that lies in the shares of two processes, with the text of its worst moment."""
    out = []
    for one in sorted(found, key=lambda f: (f['gate'], f['code'], f['who'], f['parts'], f['first'] or 0)):
        old = out[-1] if out else None
        if old and one['first'] is not None and old['first'] is not None and one['first'] <= old['last']+STEP and all(old[k] == one[k] for k in ('gate', 'code', 'who', 'parts')):
            worst = max(old, one, key=lambda f: f['size'])
            old.update(last=max(old['last'], one['last']), size=worst['size'], text=worst['text'])
            old['text'] = re.sub(r'\(frames? [^)]*\)', f'(frames {old["first"]:g} to {old["last"]:g})', old['text'])
        else:
            out.append(dict(one))
    return out


# In the visible Blender

class Check(Job):
    """A check on its way: `poll` until it returns False, then `finish`. The scene stays as it is."""

    def __init__(self, scene, first=None, last=None, most=6):
        self.scene, self.first = scene.name, scene.frame_start if first is None else first
        self.last = max(self.first, scene.frame_end if last is None else last)
        if not any(o.type == 'MESH' and not o.hide_render for o in scene.objects):
            raise Refused('There is nothing in this scene that could be checked.')
        self.lacks = [dict(gate='missing', who=obj.name, first=None, last=None, text=text) for obj, text in missing(scene.objects, scene)]
        inputs = dict(scene=scene.name, first=self.first, last=self.last, scripts=bpy.context.preferences.filepaths.use_scripts_auto_execute)
        parts = min(processes(most), 1+(self.last-self.first)//20)
        super().__init__([('checks.run:look', parts)], inputs, {'scene.blend': lambda path: bpy.ops.wm.save_as_mainfile(filepath=str(path), copy=True, check_existing=False)})

    def finish(self, context=None):
        """The faults as sentences with the frames in which they show. They are also in a text of the file."""
        told = [json.loads(path.read_text(encoding='utf-8')) for path in sorted(self.folder.glob('found_*.json'))]
        super().close()
        self.gates = {name: state for one in reversed(told) for name, state, _ in one['gates']}
        self.found = self.lacks + joined([f for one in told for f in one['found']])
        lines = [f'{TITLE}: frames {self.first} to {self.last} of {self.scene}', f'{len(self.found) or "No"} fault{"s"*(len(self.found) != 1)} found', '',
                 *(f['text'] for f in self.found), '', 'Looked at: '+', '.join(n for n, state in self.gates.items() if state != 'not needed')]
        from .reports import write_report
        scene = bpy.data.scenes.get(self.scene) or (context or bpy.context).scene
        write_report(scene, TITLE, 'ne_detail_report_name', '\n'.join(lines))
        return self.found
