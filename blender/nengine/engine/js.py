"""JavaScript rules that Python does not share: undefined, objects, arrays, 32-bit numbers, number to text."""

import json
import math
import re
import time
import unicodedata
from array import array
from decimal import ROUND_HALF_UP, Decimal
from functools import cmp_to_key, wraps
from random import Random
from types import SimpleNamespace

nan = math.nan
inf = math.inf


class _Undefined:
    """The single value of a missing property. Arithmetic with it gives NaN, comparisons are false."""

    __slots__ = ()

    def __bool__(self):
        return False

    def __repr__(self):
        return "undefined"

    def __float__(self):
        return nan

    def _nan(self, *_):
        return nan

    def _no(self, _):
        return False

    __add__ = __radd__ = __sub__ = __rsub__ = __mul__ = __rmul__ = __truediv__ = __rtruediv__ = _nan
    __neg__ = __pos__ = __abs__ = __pow__ = __rpow__ = __mod__ = __rmod__ = _nan
    __lt__ = __gt__ = __le__ = __ge__ = _no


undefined = _Undefined()


class Obj(SimpleNamespace):
    """A JavaScript object: attributes in insertion order, a missing one reads as undefined."""

    __eq__ = object.__eq__
    __ne__ = object.__ne__
    __hash__ = object.__hash__

    def __getattr__(self, name):
        getters = self.__dict__.get("__getters__")
        if getters and name in getters:
            return getters[name]()
        if name.startswith("__") and name.endswith("__"):  # Python asks for its own
            raise AttributeError(name)
        return undefined

    def __getitem__(self, key):
        return getattr(self, key if type(key) is str else text(key))

    def __setitem__(self, key, value):
        self.__dict__[key if type(key) is str else text(key)] = value


class Base:
    """Parent of translated classes: a missing attribute reads as undefined."""

    def __getattr__(self, name):
        if name.startswith("__") and name.endswith("__"):  # Python asks for its own
            raise AttributeError(name)
        return undefined

    def __getitem__(self, key):
        return getattr(self, key if type(key) is str else text(key))

    def __setitem__(self, key, value):
        setattr(self, key if type(key) is str else text(key), value)


class Error(Exception):
    @property
    def message(self):
        return str(self)


class RangeError(Error, ValueError):
    pass


class JsTypeError(Error, TypeError):
    pass


class SyntaxError_(Error):
    pass


def message(error):
    return str(error)


# ── Missing values ───────────────────────────────────────────────────────────


def nil(x):
    return x is undefined or x is None


def default(x, other):
    return other if x is undefined or x is None else x


def truthy(x):
    """JavaScript truth: empty arrays and objects count as true, NaN as false."""
    if isinstance(x, (list, array, tuple, dict)):
        return True
    return bool(x) and x == x


def get(x, *path):
    """Optional chaining: `a?.b?.c` is `get(a, "b", "c")`."""
    for key in path:
        if x is undefined or x is None:
            return undefined
        if key == 'name' and callable(x):
            x = getattr(x, 'name', getattr(x, '__name__', undefined))
        else:
            x = getattr(x, key, undefined) if type(key) is str and not isinstance(x, (list, str, dict)) else at(x, key)
    return x


def call(fn, *args):
    """`fn?.(...)`"""
    return undefined if nil(fn) else fn(*args)


# ── Objects ──────────────────────────────────────────────────────────────────

_INDEX = re.compile(r"0|[1-9]\d*\Z")


def _fields(o, *, read=True):
    if isinstance(o, dict):
        return {}
    if isinstance(o, (list, array, str)):
        return {str(i): v for i, v in enumerate(o)}
    d = getattr(o, "__dict__", None)
    if not d:
        return {}
    out = d
    if "__all__" in d:  # module exports can be provided lazily with __getattr__
        return {k: getattr(o, k) for k in d["__all__"]} if read else dict.fromkeys(d["__all__"])
    getters = d.get("__getters__")
    hidden = d.get("__non_enumerable__")
    if getters is not None or hidden is not None:
        names = dict.fromkeys(d.get("__key_order__", ()))
        names.update(d)
        out = {}
        # Enumerating property names must never construct a lazy material.
        for k in names:
            if k in ("__getters__", "__setters__", "__key_order__", "__non_enumerable__") or (hidden and k in hidden):
                continue
            if k in d:
                out[k] = d[k]
            elif getters and k in getters:
                out[k] = getters[k]() if read else undefined
    if any(k[:1].isdigit() for k in out):  # integer keys come first, in rising order
        numbered = sorted((k for k in out if _INDEX.match(k)), key=int)
        if numbered:
            out = {**{k: out[k] for k in numbered}, **out}
    return out


def _plain(o):
    """The fields themselves where nothing has to be worked out; the usual case, and the fast one."""
    return (o.__dict__ if type(o) is Obj and "__getters__" not in o.__dict__
            and "__non_enumerable__" not in o.__dict__ else None)


def fields(o, **names):
    """`const { a, b = 2 } = o` is `a, b = fields(o, a=undefined, b=2)`."""
    d = {} if o is undefined else _plain(o)
    if o is None:
        raise TypeError("None has no fields")
    if d is None:
        return [v if (v := getattr(o, k, undefined)) is not undefined else first for k, first in names.items()]
    return [v if (v := d.get(k, undefined)) is not undefined else first for k, first in names.items()]


def keys(o):
    return list(_fields(o, read=False))


def values(o):
    return list(_fields(o).values())


def entries(o):
    return [[k, v] for k, v in _fields(o).items()]


def from_entries(pairs):
    out = Obj()
    for k, v, *_ in pairs:
        out[k] = v
    return out


def merge(*sources, **last):
    """`{...a, ...b, key: value}`"""
    out = Obj()
    d = out.__dict__
    for s in sources:
        if s is not undefined and s is not None and s is not False:
            d.update(_plain(s) or _fields(s))
    d.update(last)
    return out


def assign(target, *sources):
    for s in sources:
        if type(target) is Obj and _plain(s):
            target.__dict__.update(s.__dict__)
        elif not nil(s):
            for k, v in _fields(s).items():
                setattr(target, k, v)
    return target


def omit(o, *names):
    """The rest of an object pattern: `{a, b, ...rest}`"""
    out = Obj()
    out.__dict__.update((k, v) for k, v in _fields(o).items() if k not in names)
    return out


def with_getters(o, **getters):
    names = dict.fromkeys(o.__dict__.get("__key_order__", ()))
    names.update(o.__dict__)
    names.update(getters)
    o.__dict__["__key_order__"] = tuple(k for k in names if k not in ("__getters__", "__setters__", "__key_order__", "__non_enumerable__"))
    for k in getters:
        o.__dict__.pop(k, None)  # a plain field of that name would hide it
    o.__dict__["__getters__"] = {**o.__dict__.get("__getters__", {}), **getters}
    return o


class Live(Obj):
    """Object with setters."""

    def __setattr__(self, name, value):
        setter = self.__dict__.get("__setters__", {}).get(name)
        setter(value) if setter else object.__setattr__(self, name, value)


def with_accessors(o, **parts):
    out = Live()
    out.__dict__.update(o.__dict__)
    out.__dict__["__setters__"] = {k[4:]: fn for k, fn in parts.items() if k.startswith("set_")}
    return with_getters(out, **{k: fn for k, fn in parts.items() if not k.startswith("set_")})


def is_iterable(x):
    return isinstance(x, (list, str, array, dict)) or hasattr(type(x), "__iter__")


def now():
    return time.perf_counter() * 1000


def has(o, key):
    if isinstance(o, (list, array)):
        return isinstance(key, int) and 0 <= key < len(o) or key == "length"
    key = key if type(key) is str else text(key)
    return has_own(o, key) or (not isinstance(o, Obj) and hasattr(type(o), key))


def has_own(o, key):
    name = key if type(key) is str else text(key)
    return name in getattr(o, "__dict__", {}).get("__non_enumerable__", ()) or name in _fields(o, read=False)


def remove_key(o, key):
    name = key if type(key) is str else text(key)
    if isinstance(o, _FrozenObj) and has_own(o, name):
        raise JsTypeError("Cannot delete a property of frozen data")
    if "__non_enumerable__" in o.__dict__:
        o.__dict__["__non_enumerable__"].discard(name)
    if "__getters__" in o.__dict__:
        for field in ("__getters__", "__setters__"):
            o.__dict__.get(field, {}).pop(name, None)
        o.__dict__["__key_order__"] = tuple(k for k in o.__dict__["__key_order__"] if k != name)
    o.__dict__.pop(name, None)
    return True


def set_item(o, key, value):
    """An assignment used as a value: `(o.key = value)`"""
    if type(key) is str:
        setattr(o, key, value)
    else:
        put(o, key, value) if isinstance(o, list) else o.__setitem__(key, value)
    return value


def set_missing(o, key, make, test=None):
    """`o.key ??= value`; with `test=truthy` `o.key ||= value`"""
    old = at(o, key)
    if truthy(old) if test else not nil(old):
        return old
    return set_item(o, key, make())


def bump(o, key, step, after=False):
    """`o.key++` and `++o.key` used as a value."""
    old = at(o, key)
    set_item(o, key, old + step)
    return old + step if after else old


def define_property(o, key, spec):
    if isinstance(o, _FrozenObj):
        raise JsTypeError("Cannot redefine a property of frozen data")
    present = has_own(o, key)
    if spec.enumerable is undefined and present:
        pass  # Preserve enumerability on redefinition.
    elif not spec.enumerable:
        o.__dict__.setdefault("__non_enumerable__", set()).add(key)
    elif "__non_enumerable__" in o.__dict__:
        o.__dict__["__non_enumerable__"].discard(key)
    if spec.get is not undefined:
        with_getters(o, **{key: spec.get})
    elif spec.value is not undefined or has_own(spec, 'value') or not present:
        o.__dict__.get("__getters__", {}).pop(key, None)
        setattr(o, key, spec.value)
    return o


def own_property(o, key):
    getter = o.__dict__.get("__getters__", {}).get(key)
    return Obj(get=getter) if getter else Obj(value=getattr(o, key)) if has_own(o, key) else undefined


class _FunctionWithFields:
    """A callable can expose measurements as read-only enumerable properties."""
    __slots__ = ('_function', '_read_only', '__dict__')

    def __init__(self, fn, specs):
        self._function = fn
        self._read_only = set()
        for name,spec in _fields(specs).items():
            self.__dict__[name] = spec.value
            if not spec.writable:
                self._read_only.add(name)

    def __call__(self, *args, **kwargs):
        return self._function(*args,**kwargs)

    def __setattr__(self, name, value):
        if name in getattr(self, '_read_only', ()):
            raise JsTypeError(f"Cannot assign to read only property '{name}' of function")
        object.__setattr__(self,name,value)

    def __delattr__(self, name):
        if name in self._read_only:
            raise JsTypeError(f"Cannot delete property '{name}' of function")
        object.__delattr__(self,name)


def define_properties(o, specs):
    if callable(o):
        return _FunctionWithFields(o, specs)
    for k, spec in _fields(specs).items():
        define_property(o, k, spec)
    return o


def clone(x):
    """structuredClone for plain data."""
    if isinstance(x, list):
        return [clone(v) for v in x]
    if isinstance(x, array):
        return type(x)(x)
    if isinstance(x, Obj):
        out = Obj()
        out.__dict__.update((k, clone(v)) for k, v in _fields(x).items())
        return out
    return x


# ── Arrays ───────────────────────────────────────────────────────────────────


def at(x, key):
    """Read by index or key; outside the array the answer is undefined."""
    if type(key) is str:
        if isinstance(x, (list, str, array)):
            return len(x) if key == "length" else at(x, int(key)) if _INDEX.match(key) else getattr(x, key, undefined)
        return getattr(x, key, undefined)
    if isinstance(x, (list, str, array, memoryview)):
        if type(key) is float and key.is_integer():
            key = int(key)
        return x[key] if isinstance(key, int) and 0 <= key < len(x) else undefined
    return x[key]


def from_end(x, i):
    """`x.at(-1)`: undefined where the list is too short."""
    return x[i] if -len(x) <= i < len(x) else undefined


class beside:
    """A method next to a static method of the same name: `Triangle.getNormal(...)` and `t.getNormal(...)`"""

    def __init__(self, static, method=None):
        self.static, self.method = static, method

    def __call__(self, method):
        return beside(self.static, method)

    def __get__(self, o, cls):
        return self.static.__get__(o, cls) if o is None else self.method.__get__(o, cls)


class List(list):
    """List that also carries properties: `out.pieces = []`"""

    __hash__ = object.__hash__

    def __getattr__(self, name):
        return undefined


def missing(name):
    """Stands where the translator knows no Python for `name`; it fails when it is called."""

    def fail(*_):
        raise NotImplementedError(name)

    return fail


def put(x, key, value):
    """Write by index; a list grows as a JavaScript array does."""
    if isinstance(x, (list, array)):
        key = int(key)
        if key >= len(x) and isinstance(x, list):
            x.extend([undefined] * (key + 1 - len(x)))
    x[key] = value
    return value


def take(x, n):
    """The first `n` items of an array pattern, filled up with undefined."""
    if type(x) is not list:
        x = list(x)
    m = len(x)
    return x if m == n else x[:n] if m > n else x + [undefined] * (n - m)


def length(x):
    if isinstance(x, (list, str, array, memoryview)):
        return len(x)
    return x.length


def set_length(x, n):
    if isinstance(x, list):
        del x[n:]
        x.extend([undefined] * (n - len(x)))
    else:
        x.length = n


def irange(start, stop=None, step=1, last=False):
    """Counter of `for (let i = start; i < stop; i += step)`; `last=True` stands for `<=`."""
    if stop is None:
        start, stop = 0, start
    if stop != stop or nil(stop):
        return range(0)
    if last:
        stop = math.floor(stop) + 1 if step > 0 else math.ceil(stop) - 1
    return range(int(start), math.ceil(stop) if step > 0 else math.floor(stop), step)


def _or_own(name):
    """Objects of the engine may have a method with the name of an array's: `atlas.flat(...)`"""

    def wrap(fn):
        @wraps(fn)
        def run(x, *args):
            return getattr(x, name)(*args) if isinstance(x, (Obj, Base)) else fn(x, *args)

        return run

    return wrap


def slice_of(x, start=0, stop=None):
    n = len(x)
    start = 0 if nil(start) else max(0, n + int(start)) if start < 0 else int(min(start, n))
    stop = n if nil(stop) else max(0, n + int(stop)) if stop < 0 else int(min(stop, n))
    part = x[start:stop]
    return type(x)(part) if isinstance(x, array) else part


def splice(x, start, count=None, *items):
    n = len(x)
    start = max(0, n + start) if start < 0 else min(start, n)
    stop = n if count is None else start + max(0, min(count, n - start))
    removed = x[start:stop]
    x[start:stop] = items
    return removed


def pop(x):
    return x.pop() if x else undefined


@_or_own("shift")
def shift(x):
    return x.pop(0) if x else undefined


def unshift(x, *items):
    x[:0] = items
    return len(x)


def map_keys(x):
    return range(len(x)) if isinstance(x, (list, array)) else x.keys()


@_or_own("push")
def push(x, *items):
    x.extend(items)
    return len(x)


@_or_own("fill")
def fill(x, value, start=0, stop=None):
    for i in range(*slice(int(start), None if nil(stop) else int(stop)).indices(len(x))):
        x[i] = value
    return x


def same(a, b):
    """`===` for values of unknown kind: arrays and objects compare by identity."""
    if a is b:
        return a == a
    if isinstance(a, (list, array, dict, bool)) or isinstance(b, (list, array, dict, bool)):
        return False
    return a == b


def same_value(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a != a and b != b or (a == b and math.copysign(1, a) == math.copysign(1, b))
    return same(a, b)


def index_of(x, value, start=0):
    if isinstance(x, str):
        return x.find(value, start)
    return next((i for i in range(start, len(x)) if same(x[i], value)), -1)


def last_index_of(x, value):
    if isinstance(x, str):
        return x.rfind(value)
    return next((i for i in range(len(x) - 1, -1, -1) if same(x[i], value)), -1)


def includes(x, value):
    if isinstance(x, str):
        return value in x
    return any(same(v, value) or (v != v and value != value) for v in x)


def normalize(x, form):
    """`text.normalize('NFC')`; vectors have a method of the same name without a value."""
    return unicodedata.normalize(form, x)


def concat(x, *parts):
    if isinstance(x, str):
        return x + "".join(text(p) for p in parts)
    out = list(x)
    for p in parts:
        out.extend(p) if isinstance(p, list) else out.append(p)
    return out


def join(x, sep=","):
    return sep.join("" if nil(v) else text(v) for v in x)


@_or_own("flat")
def flat(x, depth=1):
    out = []
    for v in x:
        if isinstance(v, list):
            out.extend(flat(v, depth - 1) if depth > 1 else v)
        else:
            out.append(v)
    return out


def pairs(x):
    """`x.entries()` of an array or a Map."""
    return x.entries() if isinstance(x, dict) else enumerate(x)


def find_last(x, fn):
    fn = _fit(fn, 3)
    return next((x[i] for i in range(len(x) - 1, -1, -1) if truthy(fn(x[i], i, x))), undefined)


def _fit(fn, most):
    """Call `fn` with as many arguments as it takes."""
    code = getattr(fn, "__code__", None)
    if code is None or code.co_flags & 0x04:
        return fn if code else (lambda *a: fn(a[0]))
    n = min(most, code.co_argcount - (1 if hasattr(fn, "__self__") else 0))
    return fn if n == most else (lambda *a: fn(*a[:n]))


def map_with(x, fn):
    fn = _fit(fn, 3)
    return [fn(v, i, x) for i, v in enumerate(x)]


def filter_with(x, fn):
    fn = _fit(fn, 3)
    return [v for i, v in enumerate(x) if truthy(fn(v, i, x))]


def for_each(x, fn):
    fn = _fit(fn, 3)
    if isinstance(x, Map):
        for k, v in list(x.entries()):
            fn(v, k, x)
    else:
        for i, v in enumerate(x):
            fn(v, i, x)


@_or_own("find")
def find_with(x, fn):
    fn = _fit(fn, 3)
    return next((v for i, v in enumerate(x) if truthy(fn(v, i, x))), undefined)


def find_index(x, fn):
    fn = _fit(fn, 3)
    return next((i for i, v in enumerate(x) if truthy(fn(v, i, x))), -1)


def some(x, fn):
    return find_index(x, fn) >= 0


def every(x, fn):
    fn = _fit(fn, 3)
    return all(truthy(fn(v, i, x)) for i, v in enumerate(x))


def fold(x, fn, *start):
    """Array.reduce. Not `sum()`, which corrects rounding errors and gives other last digits."""
    fn = _fit(fn, 4)
    items = enumerate(x)
    acc = start[0] if start else next(items)[1]
    for i, v in items:
        acc = fn(acc, v, i, x)
    return acc


def _compare(fn):
    def compare(a, b):
        r = fn(a, b)
        return -1 if r < 0 else 1 if r > 0 else 0

    return cmp_to_key(compare)


def _utf16(v):
    return text(v).encode("utf-16-be")


def sort(x, fn=None):
    """Sort in place and return the array; without a function JavaScript compares texts."""
    ordered = sorted(x, key=_utf16 if nil(fn) else _compare(fn))
    if isinstance(x, array) and nil(fn):
        ordered = sorted(x)
    for i, v in enumerate(ordered):
        x[i] = v
    return x


def reverse(x):
    x.reverse()
    return x


class _ById:
    """Stands for an array used as a key."""

    __slots__ = ("value",)

    def __init__(self, value):
        self.value = value

    def __hash__(self):
        return id(self.value)

    def __eq__(self, other):
        return isinstance(other, _ById) and self.value is other.value


def _key(k):
    return _ById(k) if isinstance(k, (list, array)) else k


class Map(dict):
    """Map with JavaScript's names; keeps insertion order and accepts arrays as keys."""

    __hash__ = object.__hash__
    __eq__ = object.__eq__

    def __init__(self, pairs=None):
        super().__init__()
        for k, v, *_ in [] if nil(pairs) else pairs:
            self.set(k, v)

    def __bool__(self):
        return True

    def __iter__(self):
        return iter(self.entries())

    @property
    def size(self):
        return len(self)

    def get(self, k):
        return dict.get(self, _key(k), undefined)

    def set(self, k, v):
        self[_key(k)] = v
        return self

    def has(self, k):
        return dict.__contains__(self, _key(k))

    def delete(self, k):
        return dict.pop(self, _key(k), self) is not self

    def keys(self):
        return [k.value if type(k) is _ById else k for k in dict.keys(self)]

    def entries(self):
        return [[k.value if type(k) is _ById else k, v] for k, v in dict.items(self)]

    items = entries


class Set(dict):
    """Set in insertion order."""

    __hash__ = object.__hash__
    __eq__ = object.__eq__

    def __init__(self, values=None):
        super().__init__()
        for v in [] if nil(values) else values:
            self.add(v)

    def __bool__(self):
        return True

    def __iter__(self):
        return iter(self.values())

    @property
    def size(self):
        return len(self)

    def add(self, v):
        self[_key(v)] = v
        return self

    def has(self, v):
        return dict.__contains__(self, _key(v))

    def delete(self, v):
        return dict.pop(self, _key(v), self) is not self

    def values(self):
        return list(dict.values(self))

    keys = values

    def entries(self):
        return [[v, v] for v in dict.values(self)]


# ── Typed arrays ─────────────────────────────────────────────────────────────


class _Typed(array):
    """Typed array over `array.array`: numbers round on writing, reads give plain Python numbers."""

    code = "d"

    def __new__(cls, source=0, offset=0, count=None):
        size = array(cls.code).itemsize
        if isinstance(source, (int, float)):
            return array.__new__(cls, cls.code, bytes(size * int(source)))
        if isinstance(source, memoryview):  # shares the memory of another array
            view = source.cast("B")[offset:]
            return (view if count is None else view[: count * size]).cast(cls.code)
        return array.__new__(cls, cls.code, source if isinstance(source, (list, array)) else list(source))

    def __bool__(self):
        return True

    __hash__ = object.__hash__

    def __eq__(self, other):
        return self is other

    @property
    def buffer(self):
        return memoryview(self)

    byteOffset = 0

    @property
    def byteLength(self):
        return len(self) * self.itemsize

    @property
    def BYTES_PER_ELEMENT(self):
        return self.itemsize

    def set(self, source, offset=0):
        for i, v in enumerate(source, offset):
            self[i] = v

    def copyWithin(self, to, start, stop=None):
        part = self[start:stop][: len(self) - to]
        self[to : to + len(part)] = part
        return self


class Float64Array(_Typed):
    code = "d"

    def set(self, source, offset=0):
        self[offset : offset + len(source)] = array("d", source)


class Float32Array(_Typed):
    code = "f"

    def set(self, source, offset=0):
        self[offset : offset + len(source)] = array("f", source)


class _Whole(_Typed):
    """Whole-number arrays cut fractions off and wrap around."""

    def __new__(cls, source=0, offset=0, count=None):
        if not isinstance(source, (int, float, memoryview)):
            source = [cls.fit(v) for v in source]
        return super().__new__(cls, source, offset, count)

    @classmethod
    def fit(cls, v):
        bits = 8 * array(cls.code).itemsize
        v = to_int(v) & ((1 << bits) - 1)
        return v - (1 << bits) if cls.code.islower() and v >> (bits - 1) else v

    def __setitem__(self, i, v):
        try:
            array.__setitem__(self, i, v)
        except (TypeError, OverflowError):
            array.__setitem__(self, i, self.fit(v))


class Int8Array(_Whole):
    code = "b"


class Uint8Array(_Whole):
    code = "B"


class Uint8ClampedArray(_Whole):
    code = "B"

    @classmethod
    def fit(cls, v):
        return 0 if not v > 0 else 255 if v > 255 else round(v)


class Int16Array(_Whole):
    code = "h"


class Uint16Array(_Whole):
    code = "H"


class Int32Array(_Whole):
    code = "i"


class Uint32Array(_Whole):
    code = "I"


def ArrayBuffer(size):
    return memoryview(bytearray(size))


def is_view(x):
    return isinstance(x, (array, memoryview))


# ── Numbers ──────────────────────────────────────────────────────────────────


def div(a, b):
    """Division; by zero it gives Infinity or NaN. Whole numbers that divide evenly stay whole, so they can be an index."""
    try:
        return a // b if type(a) is int and type(b) is int and a >= 0 < b and not a % b else a / b
    except ZeroDivisionError:
        return nan if a == 0 or a != a else math.copysign(inf, a) * math.copysign(1, b)


def rem(a, b):
    """`%` with the sign of the first number."""
    if type(a) is int and type(b) is int and b:
        return a % b if a >= 0 < b else int(math.fmod(a, b))
    if b == 0 or a != a or b != b or a in (inf, -inf):
        return nan
    return math.fmod(a, b)


def power(a, b):
    try:
        c = math.pow(a, b)
        # Whole numbers stay whole: 2 ** 10 may become an index.
        return int(c) if type(a) is int and type(b) is int and b >= 0 and abs(c) < 2**53 else c
    except OverflowError:
        return inf if a > 0 or b % 2 == 0 else -inf
    except ValueError:
        return inf if a == 0 else nan


def planar_length(dx, dz):
    """Scaled two-component distance for the JS corridor subdivision rule."""
    scale = max(abs(dx), abs(dz))
    if not scale or not math.isfinite(scale) or not math.isfinite(dx) or not math.isfinite(dz):
        return math.hypot(dx, dz)
    x, z = dx / scale, dz / scale
    return scale * math.sqrt(x*x + z*z)


def max_pair(a, b):
    """Math.max for the two-argument reductions in motion and clearance checks."""
    if type(a) not in (float, int) or type(b) not in (float, int):
        return max_(a, b)
    if a == b == 0:
        return a if math.copysign(1, a) > 0 else b
    return a if a >= b or a != a else b


def min_pair(a, b):
    if type(a) not in (float, int) or type(b) not in (float, int):
        return min_(a, b)
    if a == b == 0:
        return a if math.copysign(1, a) < 0 else b
    return a if a <= b or a != a else b


def max_(*args):
    """Math.max to the letter: one NaN makes the result NaN (used by `--exact`)."""
    args = [number(a) for a in args]
    return nan if any(a != a for a in args) else max(args, default=-inf)


def min_(*args):
    args = [number(a) for a in args]
    return nan if any(a != a for a in args) else min(args, default=inf)


# Math.random, the same row of numbers in every run; three.js names its objects with it.
random = Random(1).random


def whole(x):
    """A quotient as an int where it has no remainder, so that it can be an index."""
    return int(x) if x.is_integer() else x


def iround(x):
    """Math.round: halves go up."""
    if x != x or x in (inf, -inf):
        return nan if x != x else x
    low = math.floor(x)
    return low + 1 if x - low >= 0.5 else low


def sign(x):
    return x if x == 0 or x != x else 1 if x > 0 else -1


def to_int(x):
    if type(x) is int:
        return x
    x = number(x)
    return int(x) if x == x and x not in (inf, -inf) else 0


def u32(x):
    return (x if type(x) is int else to_int(x)) & 0xFFFFFFFF


def i32(x):
    x = (x if type(x) is int else to_int(x)) & 0xFFFFFFFF
    return x - 0x100000000 if x & 0x80000000 else x


def imul(a, b):
    return i32((a if type(a) is int else to_int(a)) * (b if type(b) is int else to_int(b)))


def clz32(x):
    return 32 - u32(x).bit_length()


_F32 = array("f", [0.0])


def fround(x):
    _F32[0] = x
    return _F32[0]


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def is_finite(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def is_integer(x):
    return is_finite(x) and x == math.floor(x)


def is_nan(x):
    return isinstance(x, float) and x != x


_NUMBER = re.compile(r"\s*([+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))")


def _parsed(s):
    value = float(s)
    return int(value) if abs(value) < 2**53 and value.is_integer() and (value or not s.startswith("-")) else value


def number(x):
    """Number(x)"""
    if isinstance(x, (int, float)):
        return int(x) if isinstance(x, bool) else x
    if x is None:
        return 0
    if isinstance(x, str):
        s = x.strip()
        if not s:
            return 0
        if s[:2].lower() in ("0x", "0b", "0o"):
            return int(s, 0)
        m = _NUMBER.fullmatch(s)
        return _parsed(m[1]) if m else nan
    return nan


def parse_float(x):
    m = _NUMBER.match(text(x))
    return _parsed(m[1]) if m else nan


def parse_int(x, base=10):
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"[: int(base)]
    m = re.match(rf"\s*([+-]?)(?:0x)?([{digits}]+)" if base == 16 else rf"\s*([+-]?)([{digits}]+)", text(x), re.I)
    return int(m[1] + m[2], int(base)) if m else nan


def text(x):
    """String(x)"""
    if type(x) is str:
        return x
    if x is True or x is False:
        return "true" if x else "false"
    if x is None:
        return "null"
    if isinstance(x, int):
        return str(x) if abs(x) < 10**21 else text(float(x))
    if isinstance(x, float):
        if x != x:
            return "NaN"
        if x in (inf, -inf):
            return "Infinity" if x > 0 else "-Infinity"
        if x == int(x) and abs(x) < 1e21:
            digits = repr(x)
            return str(int(x)) if "e" not in digits else str(int(Decimal(digits)))
        digits = repr(x)
        if "e" not in digits:
            return digits
        if 1e-6 <= abs(x) < 1e21:
            return format(Decimal(digits), "f")
        mantissa, exponent = digits.split("e")
        return f"{mantissa.removesuffix('.0')}e{'+' if int(exponent) > 0 else ''}{int(exponent)}"
    if isinstance(x, (list, array)):
        return join(x)
    if isinstance(x, Error):
        return f"{type(x).__name__}: {x}"
    if isinstance(x, (Obj, Base)):
        own = getattr(x, "toString", undefined)
        return "[object Object]" if nil(own) else own()
    return str(x)


def fixed(x, digits=0):
    """toFixed: ties go away from zero, judged on the exact binary value."""
    if x != x or abs(x) >= 1e21:
        return text(x)
    out = str(Decimal(x).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))
    return out[1:] if x == 0 and out[0] == "-" else out


def exponential(x, digits=undefined):
    """Format diagnostic values using JavaScript's signed exponent."""
    if not math.isfinite(x):
        return text(x)
    if digits is undefined:
        d = Decimal(text(x))
        digits = max(0, len(d.normalize().as_tuple().digits)-1)
    if not is_integer(digits) or not 0 <= digits <= 100:
        raise RangeError("Invalid number of fraction digits")
    from decimal import localcontext
    with localcontext() as context:
        context.prec = 110
        context.rounding = ROUND_HALF_UP
        value = Decimal(x if x else 0)
        exponent = value.adjusted() if x else 0
        significand = value.scaleb(-exponent).quantize(Decimal(1).scaleb(-int(digits)))
        if abs(significand) >= 10:
            significand = significand.scaleb(-1)
            exponent += 1
        return f"{significand:.{int(digits)}f}e{exponent:+d}"


def precise(x, digits):
    """toPrecision"""
    if x == 0:
        return fixed(0, digits - 1)
    d = Decimal(x)
    e = d.adjusted()
    rounded = d.quantize(Decimal(1).scaleb(e - digits + 1), rounding=ROUND_HALF_UP)
    e = rounded.adjusted()
    if e < -6 or e >= digits:
        m = fixed(float(rounded.scaleb(-e)), digits - 1)
        return f"{m}e{'+' if e >= 0 else '-'}{abs(e)}"
    return format(d.quantize(Decimal(1).scaleb(e - digits + 1), rounding=ROUND_HALF_UP), "f")


def to_string(x, base=None):
    if nil(base) or base == 10 or not is_number(x):
        return text(x)
    digits, n, out = "0123456789abcdefghijklmnopqrstuvwxyz", abs(int(x)), ""
    while n:
        n, r = divmod(n, base)
        out = digits[r] + out
    return ("-" if x < 0 else "") + (out or "0")


# ── Text ─────────────────────────────────────────────────────────────────────


def typeof(x):
    if x is undefined:
        return "undefined"
    if isinstance(x, bool):
        return "boolean"
    if isinstance(x, (int, float)):
        return "number"
    if isinstance(x, str):
        return "string"
    return "function" if callable(x) else "object"


def is_object(x):
    """`typeof x === "object"`, which also holds for null."""
    return typeof(x) == "object"


def char_code(s, i=0):
    return ord(s[i]) if 0 <= i < len(s) else nan


def split(s, sep=undefined, limit=undefined):
    if nil(sep):
        return [s]
    out = sep.re.split(s) if isinstance(sep, Regex) else list(s) if sep == "" else s.split(sep)
    return out if nil(limit) else out[:limit]


def locale_compare(a, b, *_):
    ka, kb = (a.casefold(), a.swapcase()), (b.casefold(), b.swapcase())
    return -1 if ka < kb else 1 if ka > kb else 0


class Regex:
    def __init__(self, pattern, flags=""):
        self.source, self.flags, self.lastIndex = pattern, flags, 0
        bits = (re.I if "i" in flags else 0) | (re.M if "m" in flags else 0) | (re.S if "s" in flags else 0)
        self.re = re.compile(re.sub(r"\(\?<(?![=!])", "(?P<", pattern), bits | re.A)

    def exec(self, s):
        m = self.re.search(s, self.lastIndex if "g" in self.flags else 0)
        if "g" in self.flags:
            self.lastIndex = m.end() if m else 0
        return Match(m) if m else None

    def test(self, s):
        return self.exec(text(s)) is not None


class Match(list):
    def __init__(self, m):
        super().__init__([m[0], *(undefined if g is None else g for g in m.groups())])
        self.index, self.groups = m.start(), Obj(**m.groupdict())


@_or_own("match")
def match(s, regex):
    if not isinstance(s, str):  # an object with a method of that name
        return s.match(regex)
    if "g" not in regex.flags:
        return regex.exec(s)
    return [m[0] for m in regex.re.finditer(s)] or None


def search(s, regex):
    m = regex.re.search(s)
    return m.start() if m else -1


def match_all(s, regex):
    return [Match(m) for m in regex.re.finditer(s)]


def replace(s, what, by, every=False):
    make = by if callable(by) else None
    if isinstance(what, Regex):
        repl = (lambda m: text(_fit(make, 1 + len(m.groups()))(m[0], *m.groups()))) if make else re.sub(r"\$(\d)", r"\\\1", by)
        return what.re.sub(repl, s, 0 if "g" in what.flags else 1)
    if make:
        callback = _fit(make, 3)
        return re.sub(re.escape(what), lambda m: text(callback(what, m.start(), s)), s,
                      count=0 if every else 1)
    return s.replace(what, by, -1 if every else 1)


class TextEncoder:
    def encode(self, s):
        return Uint8Array(s.encode())


class TextDecoder:
    def decode(self, data):
        return bytes(data).decode()


def json_text(x, replacer=None, indent=None):
    def plain(v):
        if isinstance(v, (Obj, Base)):
            own = getattr(v, "toJSON", undefined)
            if own is not undefined:
                return plain(own())
            return {k: plain(w) for k, w in _fields(v).items() if w is not undefined and not callable(w)}
        if isinstance(v, (list, tuple)):
            return [plain(w) for w in v]
        if isinstance(v, (array, memoryview)):
            # Typed arrays expose enumerable numeric keys to JSON.stringify.
            return {str(i): plain(w) for i, w in enumerate(v)}
        if isinstance(v, dict):
            return {}
        if v is undefined or callable(v) or (isinstance(v, float) and not math.isfinite(v)):
            return None
        return int(v) if isinstance(v, float) and v.is_integer() and abs(v) < 1e21 else v

    if x is undefined:
        return undefined
    return json.dumps(plain(x), ensure_ascii=False, indent=None if nil(indent) else indent, separators=(",", ":" if nil(indent) else ": "))


def json_parse(s):
    return json.loads(s, object_pairs_hook=from_entries)


def _read_only(*args, **kwargs):
    raise JsTypeError('Cannot modify a frozen value')


class _FrozenList(list):
    __setitem__ = __delitem__ = __iadd__ = __imul__ = _read_only
    append = clear = extend = insert = pop = remove = reverse = sort = _read_only


class _FrozenObj(Obj):
    __setattr__ = __delattr__ = __setitem__ = __delitem__ = _read_only


def frozen(value):
    """The primitive and plain-data cases used by engine catalogues."""
    return (isinstance(value, (_FrozenObj, _FrozenList, int, float, str, bool))
            or value is None or value is undefined)


def freeze_data(value, deep=False, _memo=None):
    """Freeze the engine's plain data. Do not freeze editable scene objects."""
    if type(value) not in (Obj, list, _FrozenObj, _FrozenList) or (deep and getattr(value, 'isObject3D', False)):
        return value
    if not deep and isinstance(value, (_FrozenObj, _FrozenList)):
        return value
    if _memo is None:
        _memo = {}
    elif id(value) in _memo:
        return _memo[id(value)]
    if isinstance(value, _FrozenList):
        _memo[id(value)] = value
        for i, child in enumerate(value):
            list.__setitem__(value, i, freeze_data(child, True, _memo))
        return value
    if isinstance(value, list):
        result = _FrozenList()
        _memo[id(value)] = result
        list.extend(result, (freeze_data(v, True, _memo) for v in value) if deep else value)
        return result
    _memo[id(value)] = value
    if deep:
        for k,v in value.__dict__.items():
            value.__dict__[k] = freeze_data(v, True, _memo)
    if type(value) is Obj:
        value.__class__ = _FrozenObj
    return value
