# SPDX-License-Identifier: GPL-3.0-or-later
"""A persistent background Blender, started with FOLDER MODULE:FUNCTION PARTS."""
import importlib
import json
import os
from pathlib import Path
from shutil import rmtree
import sys
from time import monotonic
import traceback

folder, function, parts = sys.argv[sys.argv.index('--')+1:]
folder, home = Path(folder), Path(__file__).resolve().parent
told = [0.0]


def say(text=None, at=None, of=None, **more):
    """Tell the job what is going on; steps at most five times a second."""
    if not more and at is not None and at != of and monotonic()-told[0] < 0.2:
        return
    told[0] = monotonic()
    message = {k: v for k, v in dict(text=text, at=at, of=of, **more).items() if v is not None}
    print('\nNEngine ' + json.dumps(message), flush=True)


def work(part):
    module, _, name = function.partition(':')
    stage = getattr(importlib.import_module(f'{home.name}.{module}'), name)
    return stage(json.loads((folder/'inputs.json').read_text(encoding='utf-8')), part, int(parts), folder, say)

def orphan():
    if folder.name.startswith('nengine_') and os.environ.get('TMPDIR') == str(folder):
        rmtree(folder, ignore_errors=True)


sys.path.insert(0, str(home.parent))
try:
    from nengine.crew import serve
    serve(work, orphan=orphan)
except Exception as error:
    traceback.print_exc()
    own = type(error).__module__.startswith(f'{home.name}.') or isinstance(error, MemoryError)
    sentence = str(error) or 'The memory is full.' if own else f'This is a fault in NEngine: {type(error).__name__}, {error}'
    say(error=sentence)
    raise SystemExit(1)
