# SPDX-License-Identifier: GPL-3.0-or-later
"""A finished plan as a file, so that other processes of the same Blender can go on from it.

Plans of the engine are functions inside functions, and its arrays share memory. `pickle` alone refuses the first and
silently parts the second. How functions are saved follows `cloudpickle` (BSD-3-Clause), here only for functions whose
module can be imported. The file holds code as Python has it in memory: read only what this Blender has written.
"""
import array
import importlib
import marshal
import pickle
import sys
import threading
from types import CellType, FunctionType, ModuleType

import numpy as np

from .engine import js


def _constant(module, *way):
    at = importlib.import_module(module)
    for key in way:
        at = at[key] if isinstance(at, list) else vars(at)[key]
    return at


def _function(code, module, name, cells):
    return FunctionType(marshal.loads(code), importlib.import_module(module).__dict__, name, None, cells)


def _fill_function(made, state):
    made.__defaults__, made.__kwdefaults__, more = state
    made.__dict__.update(more)


def _cell():
    return CellType()


def _fill_cell(cell, content):
    if content:
        cell.cell_contents, = content


def _content(cell):
    try:
        return (cell.cell_contents,)
    except ValueError:  # a name that has no value yet
        return ()


def _fill_map(made, state):
    more, items = state
    if more:
        made.__dict__.update(more)
    for key, value in items:
        dict.setdefault(made, js._key(key), value)


def _fill_list(made, items):
    list.extend(made, items)


def _items(it):
    return [(k.value if type(k) is js._ById else k, v) for k, v in dict.items(it)]


def _view(base, offset, form, shape, strides, numpy):
    if numpy:
        return np.ndarray(shape, form, base, offset, strides)
    return memoryview(base).cast('B')[offset:offset+shape[0]*np.dtype(form).itemsize].cast(form)


def _address(it):
    return np.asarray(it).__array_interface__['data'][0]


def _names():
    """Everything the modules of the engine have by name."""
    home = js.__name__.rpartition('.')[0]
    return {(m, n): v for m, module in list(sys.modules.items()) if m.startswith(home) for n, v in list(vars(module).items()) if n[:2] != '__'}


class _Pickler(pickle.Pickler):
    def __init__(self, file, keeper):
        super().__init__(file, 5)
        self.fixed = keeper.fixed

    def reducer_override(self, it):
        kind = type(it)
        if id(it) in self.fixed:
            return _constant, self.fixed[id(it)]
        if kind is ModuleType:
            return importlib.import_module, (it.__name__,)
        if kind is CellType:
            return _cell, (), _content(it), None, None, _fill_cell
        if kind is FunctionType:
            at = sys.modules.get(it.__module__)
            for name in it.__qualname__.split('.'):
                at = getattr(at, name, None)
            if at is it:
                return NotImplemented
            return _function, (marshal.dumps(it.__code__), it.__module__, it.__name__, it.__closure__), \
                (it.__defaults__, it.__kwdefaults__, it.__dict__), None, None, _fill_function
        if kind is js._FrozenList:  # pickle would fill it with `extend`, which a frozen list refuses
            return kind, (), list(it), None, None, _fill_list
        if isinstance(it, (js.Map, js.Set)):
            return kind, (), (it.__dict__, _items(it)), None, None, _fill_map
        if kind is memoryview or kind is np.ndarray and it.base is not None:
            base = it
            while isinstance(base, (memoryview, np.ndarray)) and (up := base.obj if type(base) is memoryview else base.base) is not None:
                base = up
            if isinstance(base, (array.array, np.ndarray)):
                form = it.format if kind is memoryview else it.dtype.str
                return _view, (base, _address(it)-_address(base), form, it.shape, it.strides, kind is np.ndarray)
        return NotImplemented


def _deep(work):
    """Run with room for a plan whose parts hold each other thousands of levels deep."""
    result, limit, stack = [], sys.getrecursionlimit(), threading.stack_size(1 << 29)

    def run():
        try:
            result.append((work(), None))
        except BaseException as error:
            result.append((None, error))

    sys.setrecursionlimit(200000)
    try:
        thread = threading.Thread(target=run)
        thread.start()
        thread.join()
    finally:
        sys.setrecursionlimit(limit)
        threading.stack_size(stack)
    value, error = result[0]
    if error:
        raise error
    return value


class Keeper:
    """Make one after the imports and before the plan: what modules hold by then, every process has for itself."""

    def __init__(self):
        self.names, self.fixed, self.stores = _names(), {id(js.undefined): (js.__name__, 'undefined')}, []
        todo = [(v, way) for way, v in self.names.items()]
        while todo:
            it, way = todo.pop()
            if not isinstance(it, (js.Obj, js.Base, list, dict, array.array)) or id(it) in self.fixed:
                continue
            self.fixed[id(it)] = way
            if isinstance(it, dict):
                self.stores.append(it)
            elif not isinstance(it, array.array):
                todo += [(v, (*way, k)) for k, v in (enumerate(it) if isinstance(it, list) else vars(it).items())]

    def save(self, path, plan):
        """With the plan goes what modules have written down since, for example the hem of a coat, and their counters."""
        def work():
            with open(path, 'wb') as file:
                late = [(*way, v) for way, v in _names().items() if v is not self.names.get(way, self)]
                _Pickler(file, self).dump((plan, late, [(it, _items(it)) for it in self.stores if len(it)]))
        _deep(work)


def load(path):
    def work():
        with open(path, 'rb') as file:
            plan, late, stores = pickle.load(file)
        for module, name, value in late:
            setattr(importlib.import_module(module), name, value)
        for it, items in stores:
            _fill_map(it, (None, items))
        return plan
    return _deep(work)
