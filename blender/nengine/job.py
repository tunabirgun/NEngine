# SPDX-License-Identifier: GPL-3.0-or-later
"""Long work in background Blenders, so that the visible one stays usable.

A job runs stages one after the other. A stage is a function of the add-on, `module:function`, that runs in one or more
processes. Each process gets the inputs, its share and the folder of the job, and leaves files there. Nothing in the
scene changes here: whoever started the job reads the files when it is done.
"""
import atexit
import ctypes
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import tempfile
import threading
from time import monotonic

import bpy

ROOM = 0.5e9  # bytes of memory for one process
MARK = 'NEngine '  # begins every line of a process that is meant for the job
QUIET = {'creationflags': subprocess.CREATE_NO_WINDOW} if sys.platform == 'win32' else {}
running = set()


class Refused(ValueError):
    """The work cannot be done as asked. The text is a sentence for the user."""


def free_memory():
    """Bytes that programs can still take without pushing others out, or None if the system does not say."""
    try:
        if sys.platform == 'win32':
            class Status(ctypes.Structure):
                _fields_ = [('size', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [(n, ctypes.c_ulonglong) for n in 'total free page_total page_free virtual virtual_free extended'.split()]
            status = Status(size=ctypes.sizeof(Status))
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
            return status.free
        if sys.platform == 'darwin':
            # Memory available to this process, including reclaimable pages, from libSystem.
            available = ctypes.CDLL(None).os_proc_available_memory
            available.restype = ctypes.c_size_t
            return available() or None
        return int(re.search(r'MemAvailable:\s+(\d+)', Path('/proc/meminfo').read_text())[1])*1024
    except (OSError, TypeError, AttributeError, ValueError):
        return None


def processes(most):
    """How many processes may run side by side: one core stays free, and there must be memory for each."""
    if most <= 1:
        return 1
    memory = free_memory()
    return max(1, min(most, (os.cpu_count() or 2)-1, most if memory is None else int(memory/ROOM)))


class Job:
    """`stages` is a list of (function, number of processes). Call `poll` until it returns False."""

    def __init__(self, stages, inputs, files=None):
        self.stages, self.inputs, self.steps = list(stages), inputs, len(stages)
        self.place = tempfile.TemporaryDirectory(prefix='nengine_', dir=bpy.app.tempdir, ignore_cleanup_errors=True)
        self.folder = Path(self.place.name)
        (self.folder/'inputs.json').write_text(json.dumps(inputs), encoding='utf-8')
        for name, write in (files or {}).items():
            write(self.folder/name)
        self.state, self.error, self.start, self.ready = 'running', '', monotonic(), set()
        self.children, self.threads, self.said, self.tail = [], [], {}, []
        self.lines = queue.SimpleQueue()
        running.add(self)
        self._next()

    def _next(self):
        function, parts = self.stages.pop(0)
        self.said, self.tail, self.parts = {}, [], parts
        here = dict.fromkeys(('TMPDIR', 'TEMP', 'TMP'), str(self.folder))  # so that nothing of a process outlives the job
        # The process sees the end of its input when this Blender is gone, however that happened, and stops.
        self.children = [subprocess.Popen(
            [bpy.app.binary_path, '--background', '--factory-startup', '--offline-mode', '--disable-autoexec',
             '-t', '1', '--python-exit-code', '1',
             '--python', str(Path(__file__).with_name('worker.py')), '--', str(self.folder), function, str(part), str(parts)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding='utf-8', errors='replace', env={**os.environ, **here}, **QUIET)
            for part in range(parts)]
        self.threads = [threading.Thread(target=self._listen, args=(k, c.stdout), daemon=True) for k, c in enumerate(self.children)]
        for thread in self.threads:
            thread.start()

    def _listen(self, part, stream):
        for line in stream:
            self.lines.put((part, line.rstrip()))

    def _read(self):
        while not self.lines.empty():
            part, line = self.lines.get()
            if not line.startswith(MARK):
                self.tail = [*self.tail[-19:], line]
                continue
            message = json.loads(line[len(MARK):])
            self.error = self.error or message.get('error', '')
            self.said.setdefault(part, {}).update(message)
        for name in {n for m in self.said.values() for n in m.get('ready', ())}:
            if sum(name in m.get('ready', ()) for m in self.said.values()) == self.parts:
                self.ready.add(name)

    def poll(self):
        """Go on with the work. False once the job is done, failed or cancelled."""
        if self.state != 'running':
            return False
        codes = [c.poll() for c in self.children]
        if None not in codes or any(codes):
            for thread in self.threads:
                thread.join(2)
        self._read()
        if self.error or any(codes):
            self.error = self.error or f'A background Blender stopped with code {next(filter(None, codes))}. The computer may be short of memory.'
            self.close('failed')
        elif None not in codes:
            if self.stages:
                self._let_go()
                self._next()
            else:
                self._let_go()
                self.state = 'done'
        return self.state == 'running'

    def wait(self, tell=None):
        """For scripts and Blender without a window."""
        said = None
        while self.poll():
            if tell and self.text != said:
                said = self.text
                tell(said)
            threading.Event().wait(0.1)
        return self.state == 'done'

    @property
    def text(self):
        """One line on what is going on."""
        told = [m for m in self.said.values() if 'text' in m]
        if not told:
            return f'Starting, {monotonic()-self.start:.0f} s'
        first, steps = told[0]['text'], [m for m in told if m['text'] == told[0]['text']]
        at, of = (sum(m.get(k, 0) for m in steps) for k in ('at', 'of'))
        return f'{first}{f" {at} of {of}" if of else f", step {at}" if at else ""}, {monotonic()-self.start:.0f} s'

    @property
    def share(self):
        """How much of the work is done, between 0 and 1. Every stage counts the same."""
        now = sum(m['at']/m['of'] for m in self.said.values() if m.get('of'))/self.parts
        return 1 if self.state == 'done' else (self.steps-len(self.stages)-1+now)/self.steps

    def _let_go(self):
        for c in self.children:
            for stream in (c.stdin, c.stdout):
                stream.close()
        self.children = []

    def close(self, state='cancelled'):
        """End everything that still runs and remove the files. May be called at any time, also twice."""
        for c in self.children:
            if c.poll() is None:
                c.terminate()
        for c in self.children:
            try:
                c.wait(3)
            except subprocess.TimeoutExpired:
                c.kill()
                c.wait()
        for thread in self.threads:
            thread.join(2)
        self._let_go()
        self.place.cleanup()
        if self.state == 'running':
            self.state = state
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
