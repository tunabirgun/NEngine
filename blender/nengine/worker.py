# SPDX-License-Identifier: GPL-3.0-or-later
"""One process of a job, started by `job.py`: blender -b --python worker.py -- FOLDER MODULE:FUNCTION PART PARTS"""
import importlib
import json
import os
from pathlib import Path
from shutil import rmtree
import sys
import threading
from time import monotonic
import traceback

folder, function, part, parts = sys.argv[sys.argv.index('--')+1:]
folder, home = Path(folder), Path(__file__).resolve().parent
told = [0.0]


def say(text=None, at=None, of=None, **more):
    """Tell the job what is going on; steps at most five times a second."""
    if not more and at is not None and at != of and monotonic()-told[0] < 0.2:
        return
    told[0] = monotonic()
    message = {k: v for k, v in dict(text=text, at=at, of=of, **more).items() if v is not None}
    print('\nNEngine ' + json.dumps(message), flush=True)


def stop_with_blender():
    """The visible Blender holds the other end of the input. When that is gone, nobody waits for this work any more."""
    while os.read(0, 4096):
        pass
    rmtree(folder, ignore_errors=True)
    os._exit(1)


threading.Thread(target=stop_with_blender, daemon=True).start()
sys.path.insert(0, str(home.parent))
try:
    module, _, name = function.partition(':')
    work = getattr(importlib.import_module(f'{home.name}.{module}'), name)
    work(json.loads((folder/'inputs.json').read_text(encoding='utf-8')), int(part), int(parts), folder, say)
except Exception as error:
    traceback.print_exc()
    own = type(error).__module__.startswith(f'{home.name}.') or isinstance(error, MemoryError)
    sentence = str(error) or 'The memory is full.' if own else f'This is a fault in NEngine: {type(error).__name__}, {error}'
    say(error=sentence)
    raise SystemExit(1)
