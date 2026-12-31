# SPDX-License-Identifier: MIT
"""Check the ability index without importing Blender or running the indexed code.

Use Python's syntax tree for definitions (https://docs.python.org/3/library/ast.html).
Paths start at nengine, calls omit the nengine prefix and tests start at blender.
"""
import ast
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / 'nengine'


def inventory():
    """Keep exact native paths and one gate-compatible glob per generated folder."""
    paths = {}
    for file in sorted(PACKAGE.rglob('*.py')):
        rel = file.relative_to(PACKAGE)
        key = rel.parent / '*.py' if rel.parts[0] == 'engine' else rel
        parts = rel.parent.parts if rel.name == '__init__.py' else rel.with_suffix('').parts
        module = '.'.join(parts)
        if module in paths:
            raise ValueError(f'Ambiguous module {module} in {file} and {paths[module][1]}')
        paths[module] = (key.as_posix(), file)
    return paths


@lru_cache(None)
def definitions(file):
    # Older hosts cannot parse the generated f-strings. Their headers are uniform.
    if sys.version_info < (3, 12) and PACKAGE / 'engine' in file.parents:
        return set(re.findall(r'^(?:class|(?:async )?def) (\w+)[(:]', file.read_text(encoding='utf-8'), re.M))
    tree = ast.parse(file.read_bytes(), filename=str(file))
    return {node.name for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}


def words(values):
    return isinstance(values, list) and values and all(isinstance(v, str) and v.strip() for v in values)


def validate(rows, paths, tests):
    errors = []
    expected = {key for key, _ in paths.values()}
    covered = Counter()
    names = set()
    for i, row in enumerate(rows, 1):
        if not isinstance(row, dict) or not words([row.get(k) for k in ('ability', 'purpose', 'entry', 'test')]):
            errors.append(f'Row {i} needs an ability, purpose, entry and test')
            continue
        name = row['ability']
        if name.casefold() in names:
            errors.append(f'Duplicate ability {name}')
        names.add(name.casefold())
        if not words(row.get('keywords')):
            errors.append(f'{name} needs search words')
        if row['test'] not in tests:
            errors.append(f"{name} names an unknown test {row['test']}")
        modules = row.get('modules')
        if not words(modules):
            errors.append(f'{name} needs modules')
            continue
        covered.update(modules)
        for key in sorted(set(modules) - expected):
            errors.append(f'{name} names an unknown module {key}')
        if 'also' in row and not words(row['also']):
            errors.append(f'{name} needs valid additional calls')
            continue
        for call in [row['entry'], *row.get('also', [])]:
            module, _, symbol = call.rpartition('.')
            key, file = paths.get(module, (None, None))
            if (not all(part.isidentifier() for part in call.split('.'))
                    or key not in modules or symbol not in definitions(file)):
                errors.append(f'{name} has no local entry point {call}')
    for key in sorted(expected):
        if covered[key] != 1:
            errors.append(f'{key} listed {covered[key]} times, expected once')
    return errors


def controls():
    """Break one reference at a time in a small example, then restore it."""
    paths = {'api': ('api.py', PACKAGE / 'api.py'),
             'scene.sea': ('scene/sea.py', PACKAGE / 'scene/sea.py'),
             'engine.index': ('engine/*.py', PACKAGE / 'engine/index.py')}
    tests = {'tests/liquids.py'}
    row = dict(ability='Water', purpose='Bake waves', keywords=['ocean'], test='tests/liquids.py',
               modules=['api.py', 'scene/sea.py', 'engine/*.py'], entry='scene.sea.bake_sea')
    for change, reason in [
        (dict(modules=row['modules'][1:]), 'api.py listed 0 times'),
        (dict(modules=row['modules'][:-1]), 'engine/*.py listed 0 times'),
        (dict(modules=row['modules'] + ['api.py']), 'listed 2 times'),
        (dict(modules=row['modules'] + ['missing.py']), 'unknown module'),
        (dict(modules=row['modules'] + ['engine/missing/*.py']), 'unknown module'),
        (dict(entry='scene.sea.missing'), 'no local entry'),
        (dict(also=['api.missing']), 'no local entry'),
        (dict(test='tests/missing.py'), 'unknown test'),
        (dict(keywords=[]), 'search words'),
    ]:
        faults = validate([{**row, **change}], paths, tests)
        if not any(reason in error for error in faults) or validate([row], paths, tests):
            raise AssertionError((change, faults))
    if not any('Duplicate ability' in e for e in validate([row, row], paths, tests)):
        raise AssertionError('Accepted a duplicate ability')


if __name__ == '__main__':
    paths = inventory()
    rows = json.loads((PACKAGE / 'abilities.json').read_text(encoding='utf-8'))
    tests = {p.relative_to(ROOT).as_posix() for p in (ROOT / 'tests').rglob('*.py') if p.is_file()}
    errors = validate(rows, paths, tests)
    if errors:
        raise SystemExit('\n'.join(errors))
    controls()
    print(f'PASS {len(rows)} abilities cover {len(paths)} modules')
