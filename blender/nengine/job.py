# SPDX-License-Identifier: GPL-3.0-or-later
"""Long work in background Blenders, so that the visible one stays usable.

A job runs stages one after the other. A stage is a function of the add-on, `module:function`, that runs in one or more
processes. Workers leave their files for the caller. Closing a completed job keeps its worker log in the scene.
"""
import atexit
import json
import os
from pathlib import Path
import queue
import tempfile
import threading
from time import monotonic

import bpy

from . import crew

running = set()


class Refused(ValueError):
    """The work cannot be done as asked. The text is a sentence for the user."""


def free_memory():
    """Bytes that programs can still take without pushing others out, or None if the system does not say."""
    return crew.memory()[1]


def processes(most):
    """A ceiling. Live memory must not change the stage's file boundaries."""
    return max(1, min(most, (os.cpu_count() or 2)-1))


class Job:
    """Stages are (function, parts[, worker limit]). Poll until done."""

    def __init__(self, stages, inputs, files=None):
        self.stages, self.inputs, self.steps = list(stages), inputs, len(stages)
        self.place = tempfile.TemporaryDirectory(prefix='nengine_', dir=bpy.app.tempdir, ignore_cleanup_errors=True)
        self.folder = Path(self.place.name)
        (self.folder/'inputs.json').write_text(json.dumps(inputs), encoding='utf-8')
        for name, write in (files or {}).items():
            write(self.folder/name)
        self.state, self.error, self.start, self.ready = 'running', '', monotonic(), set()
        self.cancel, self.log, self.history = threading.Event(), [], []
        self.origin = getattr(bpy.context.scene, 'session_uid', None) if hasattr(bpy, 'context') else None
        self.lines = queue.SimpleQueue()
        running.add(self)
        self._next()

    def _next(self):
        function, parts, *limit = self.stages.pop(0)
        self.said, self.tail, self.parts = {}, [], parts
        here = dict.fromkeys(('TMPDIR', 'TEMP', 'TMP'), str(self.folder))  # so that nothing of a process outlives the job
        command = [bpy.app.binary_path, '--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1',
                   '-t', '2', '--disable-autoexec', '--python', str(Path(__file__).with_name('worker.py')),
                   '--', str(self.folder), function, str(parts)]

        largest = max(f.stat().st_size for f in self.folder.rglob('*') if f.is_file())  # often a scene that every process opens

        def background():
            try:
                result = crew.run(command, range(parts), most=limit[0] if limit else parts, cancel=self.cancel, memory=max(.6*crew.GiB, 1.5*largest),
                                  graphics=function == 'ui.output.finish_job:process',
                                  env={**os.environ, **here}, tell=self.log.append, progress=lambda i, m: self.lines.put((i, m)))
                if parts > 1:
                    self.history.extend([function, *result.log])
            except crew.WorkerError as error:
                message = (f'A background Blender stopped with code {error.code}. The computer may be short of memory.'
                           if error.code is not None else error.message)
                self.lines.put((0, dict(error=message, tail=error.tail)))
            except Exception as error:
                self.lines.put((0, dict(error=str(error) or type(error).__name__)))
        self.thread = threading.Thread(target=background, daemon=True)
        self.thread.start()

    def _read(self):
        while not self.lines.empty():
            part, message = self.lines.get()
            self.error = self.error or message.get('error', '')
            self.tail = message.get('tail', self.tail)
            self.said.setdefault(part, {}).update(message)
        for name in {n for m in self.said.values() for n in m.get('ready', ())}:
            if sum(name in m.get('ready', ()) for m in self.said.values()) == self.parts:
                self.ready.add(name)

    def poll(self):
        """Go on with the work. False once the job is done, failed or cancelled."""
        if self.state != 'running':
            return False
        finished = not self.thread.is_alive()
        self._read()
        if self.error:
            self.close('failed')
        elif finished:
            if self.stages:
                self._next()
            else:
                self.state = 'done'
        return self.state == 'running'

    def wait(self, tell=None):
        """For scripts and Blender without a window."""
        said = None
        while self.poll():
            if tell and self.text != said:
                said = self.text
                tell(said)
            self.thread.join(0.1)
        return self.state == 'done'

    @property
    def text(self):
        """One line on what is going on."""
        told = [m for m in self.said.values() if 'text' in m]
        status = f'{monotonic()-self.start:.0f} s'
        if self.parts > 1 and self.log:
            status += ', '+self.log[-1]
        if not told:
            return 'Starting, '+status
        first, steps = told[0]['text'], [m for m in told if m['text'] == told[0]['text']]
        at, of = (sum(m.get(k, 0) for m in steps) for k in ('at', 'of'))
        return f'{first}{f" {at} of {of}" if of else f", step {at}" if at else ""}, {status}'

    @property
    def share(self):
        """How much of the work is done, between 0 and 1. Every stage counts the same."""
        now = sum(m['at']/m['of'] for m in self.said.values() if m.get('of'))/self.parts
        return 1 if self.state == 'done' else (self.steps-len(self.stages)-1+now)/self.steps

    def close(self, state='cancelled'):
        """End everything that still runs and remove the files. May be called at any time, also twice."""
        self.cancel.set()
        self.thread.join()
        self.place.cleanup()
        if self.state == 'running':
            self.state = state
        if self in running and self.state == 'done' and self.origin and self.history:
            from .checks.reports import write_report
            scene = next((s for s in bpy.data.scenes if s.session_uid == self.origin), None)
            if scene and scene.is_editable:
                write_report(scene, 'Worker Log', 'ne_worker_report', '\n'.join(self.history))
        running.discard(self)


@bpy.app.handlers.persistent
def close_all(*_):
    for job in list(running):
        job.close()


def register():
    bpy.app.handlers.load_pre.append(close_all)
    atexit.register(close_all)


def unregister():
    close_all()
    bpy.app.handlers.load_pre.remove(close_all)
    atexit.unregister(close_all)
