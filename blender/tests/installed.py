# SPDX-License-Identifier: MIT
"""Run a Blender regression against the files installed in the test profile."""
from pathlib import Path
import runpy
import sys

import bpy

index = sys.argv.index('--') + 1
out = Path(sys.argv.pop(index)).resolve()
name = sys.argv.pop(index)
tests = Path(__file__).resolve().parent
repository = Path(bpy.utils.user_resource('EXTENSIONS')).resolve() / 'user_default'
package = repository / 'nengine'
if (not bpy.app.background or not name.isidentifier() or name == 'installed'
        or not repository.is_relative_to(out / 'profile') or not (package / '__init__.py').is_file()):
    raise RuntimeError('Use the isolated profile created by the install test')
sys.path[:0] = [str(repository), str(tests)]
import nengine

assert Path(nengine.__file__).resolve().parent == package
runpy.run_path(str(tests / (name + '.py')), run_name='__main__')
loaded = [Path(module.__file__).resolve() for key, module in sys.modules.items()
          if key.startswith('nengine.') and getattr(module, '__file__', None)]
assert loaded and all(p.is_relative_to(package) for p in loaded)
print('PASS', name, len(loaded), 'installed modules')
