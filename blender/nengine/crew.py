# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistent JSON workers. Policy from src/runtime/governor.js,
queue and watchdog from src/capture/capture_sharded.mjs."""
from collections import deque
from concurrent.futures import CancelledError
from contextlib import contextmanager, nullcontext
import ctypes as c
import json
import math
import mmap
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading
from time import monotonic, sleep

GiB = 2**30
WINDOW, HOLD = 10, 120
MARK = 'NEngine '
WINDOWS = sys.platform == 'win32'

def _read(get):
    try:
        return get()
    except (OSError, ValueError, AttributeError, TypeError, IndexError, KeyError, subprocess.SubprocessError):
        return None

def _output(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=1.5)

def _memory():
    if WINDOWS:
        class Status(c.Structure):
            _fields_ = [('size', c.c_uint32), ('load', c.c_uint32), ('total', c.c_uint64), ('free', c.c_uint64), ('rest', c.c_uint64*5)]
        s = Status(size=c.sizeof(Status))
        if c.windll.kernel32.GlobalMemoryStatusEx(c.byref(s)):
            return s.total, s.free
    elif sys.platform == 'darwin':
        counts = dict(re.findall(r'Pages (\w+):\s+(\d+)', _read(lambda: _output('vm_stat')) or ''))
        free = _read(lambda: sum(int(counts[k]) for k in ('free', 'inactive', 'speculative'))*mmap.PAGESIZE)
        return _read(lambda: os.sysconf('SC_PHYS_PAGES')*mmap.PAGESIZE), free
    elif sys.platform.startswith('linux'):
        mem = dict(re.findall(r'(Mem\w+):\s+(\d+)', Path('/proc/meminfo').read_text()))
        total, free = (_read(lambda: int(mem[k])*1024) for k in ('MemTotal', 'MemAvailable'))
        group = Path('/sys/fs/cgroup')
        cap = _read(lambda: int((group/'memory.max').read_text()))
        if cap and total and cap <= total:
            used = _read(lambda: int((group/'memory.current').read_text()))
            return cap, min(free, max(0, cap-used)) if None not in (free, used) else None
        return total, free

def memory():
    return _read(_memory) or (None, None)

_MACH_HOST = _read(lambda: c.CDLL(None).mach_host_self()) if sys.platform == 'darwin' else None
def _cpu():
    if WINDOWS:
        idle, kernel, user = (c.c_uint64() for _ in range(3))
        if c.windll.kernel32.GetSystemTimes(c.byref(idle), c.byref(kernel), c.byref(user)):
            return idle.value, kernel.value+user.value
    elif sys.platform == 'darwin':
        lib, ticks = c.CDLL(None), (c.c_uint*4)()
        if _MACH_HOST and not lib.host_statistics(_MACH_HOST, 3, ticks, c.byref(c.c_uint(4))):
            return ticks[2], sum(ticks)  # Mach HOST_CPU_LOAD_INFO
    else:
        ticks = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
        return ticks[3], sum(ticks)

def _windows(children, previous, elapsed):
    """Win32 PSAPI page files, working sets and process times."""
    pages, sizes, times = [], [], {}
    class PageFile(c.Structure):
        _fields_ = [('header', c.c_uint64), ('total', c.c_size_t), ('used', c.c_size_t), ('peak', c.c_size_t)]
    @c.WINFUNCTYPE(c.c_int, c.c_void_p, c.POINTER(PageFile), c.c_wchar_p)
    def visit(_, info, name):
        pages.append(info.contents.used)
        return 1
    swap = sum(pages)*mmap.PAGESIZE if c.windll.psapi.EnumPageFilesW(visit, None) else None
    for child in children:
        handle, counters = c.c_void_p(int(child._handle)), (c.c_size_t*9)()
        if c.windll.psapi.GetProcessMemoryInfo(handle, counters, c.sizeof(counters)):
            sizes.append(counters[2])  # WorkingSetSize on 64-bit Windows
        clock = [c.c_uint64() for _ in range(4)]
        if c.windll.kernel32.GetProcessTimes(handle, *map(c.byref, clock)):
            times[child.pid] = (clock[2].value + clock[3].value)/1e7
    own = sum(t-previous[k] for k, t in times.items())/elapsed if times and times.keys() == previous.keys() and elapsed > 0 else None
    previous.clear()
    previous.update(times)
    return swap, max(sizes, default=None), own

def _pressure():
    if sys.platform == 'darwin':
        return int(_output('sysctl', '-n', 'kern.memorystatus_vm_pressure_level'))
    psi = dict(re.findall(r'(\w+) avg10=([\d.]+)', Path('/proc/pressure/memory').read_text()))
    return 4 if float(psi['full']) > 5 else 2 if float(psi['some']) > 10 else 1

def _swap():
    if sys.platform == 'darwin':
        used, suffix = re.search(r'used\s*=\s*([\d.]+)\s*([BKMGT])', _output('sysctl', '-n', 'vm.swapusage')).groups()
        return float(used)*1024**'BKMGT'.index(suffix)
    return int(re.search(r'^pswpout\s+(\d+)', Path('/proc/vmstat').read_text(), re.M)[1])*mmap.PAGESIZE

class Host:
    def __init__(self):
        self.cpu, self.last, self.times = _read(_cpu), monotonic(), {}

    def sample(self, children):
        total, free = memory()
        now, cpu, cores, idle = monotonic(), _read(_cpu), os.cpu_count(), None
        if cpu and self.cpu and cores and cpu[1] > self.cpu[1]:
            idle = cores*(cpu[0]-self.cpu[0])/(cpu[1]-self.cpu[1])
        if WINDOWS:
            ratio = free/total if total and free is not None else None
            pressure = None if ratio is None else 4 if ratio < .05 else 2 if ratio < .1 else 1
            swap, rss, own = _read(lambda: _windows(children, self.times, now-self.last)) or (None,)*3
        else:
            pressure, swap = _read(_pressure), _read(_swap)
            pids = ','.join(str(p.pid) for p in children)
            raw = _read(lambda: _output('ps', '-p', pids, '-o', 'pid=,rss=,pcpu=,time=')) if pids else ''
            rows = [line.split() for line in (raw or '').splitlines()]
            rss = _read(lambda: max(int(row[1]) for row in rows)*1024)
            own = _read(lambda: sum(float(row[2]) for row in rows)/100) if len(rows) == len(children) else None
            if sys.platform.startswith('linux'):  # ps rounds to whole seconds
                self.times = {p.pid: _read(lambda: Path(f'/proc/{p.pid}/stat').read_text().rsplit(')', 1)[1].split()[11:13]) for p in children}
            else:
                self.times = _read(lambda: {int(row[0]):row[3] for row in rows}) or {}
        self.cpu, self.last = cpu, now
        return dict(total=total, free=free, pressure=pressure, swap=swap, idle=idle, cores=cores, own=own, rss=rss)

def reserve(total):
    return max(3*GiB, .15*total)

class Governor:
    """Grow one at a time. Judge only whole warm units begun after delivery."""
    def __init__(self, least, most, every, memory):
        self.n = self.least = least
        self.most, self.every, self.floor = most, every, memory or 0
        self.need, self.peak, self.since = self.floor, 0, 0
        self.rate, self.armed, self.samples, self.baseline = None, None, [], []
        self.low = self.quiet = self.last = None
        self.dropped, self.until, self.bar, self.fails = -math.inf, 0, 0, 0
        self.tried, self.snapshot, self.good, self.swaps = 0, (0, 0), [0, 0], deque()

    def start(self, *, cores, idle, total, free, pressure, rss, own, **_):
        """Short stages cannot wait for a throughput trial to ramp up. Asked again until the first unit is done: one reading may catch a bad moment."""
        if cores and total and free and 0 < free <= total and pressure == 1:
            room = (self.n if rss else 0)+(free-reserve(total))/max(self.floor, rss or 0, .6*GiB)
            self.n = max(self.n, int(min(self.most, cores/2, room, cores if idle is None else idle+(own or 0))))

    def drop(self, t, why, memory=False):
        if self.n > self.least:
            self.n -= 1
            self.dropped, self.low, self.armed, self.samples = t, None, None, []
            self.good, self.snapshot = [0, 0], getattr(self, 'after', (0, 0))
            if memory:
                self.fails, self.dropped_size = min(3, self.fails+1), self.need
                self.bar = max(self.snapshot[0], self.bar, self.tried if self.fails > 1 else 0) + self.margin
            self.until = t + HOLD*(2**(self.fails-1) if memory else 1)
            return why

    def report(self, t, start, cold, size=1):
        if cold and self.armed == math.inf:
            self.armed = t
        if cold or start < (self.armed or 0) or t <= start:
            return
        self.samples.append((t-start)/size)
        if len(self.samples) >= self.n*(2 if self.armed is not None else 1):
            rate = self.n*len(self.samples)/sum(self.samples)
            if self.armed is not None:
                # Overlapping times or a broad mix cannot establish a slowdown.
                similar = all(max(s) <= 1.5*min(s) for s in (self.baseline, self.samples))
                if similar and rate < self.rate*1.20 and min(self.samples) >= max(self.baseline):
                    return self.drop(t, 'speed gain below 20%')
                self.bar = self.fails = 0
            self.rate, self.armed, self.baseline, self.samples = rate, None, self.samples, []

    def tick(self, t, pending, *, total, free, pressure, swap, idle, cores, own, rss):
        gap, self.last = 0 if self.last is None else t-self.last, t
        if not 0 <= gap <= max(WINDOW, 5*self.every):
            self.swaps.clear()
            self.low = self.quiet = self.rate = self.armed = None
            self.samples = []
            return
        if (pressure not in (None, 1, 2, 4) or total and free is not None and free > total
                or any(x is not None and not 0 <= x < math.inf for x in (free, total, swap, idle, own, rss, cores))):
            return 'invalid reading'
        if rss:
            self.peak = max(rss, self.peak)
            if rss >= self.need or t-self.since >= HOLD:
                self.need = max(self.floor, rss, (self.need+self.peak)/2)
                self.peak, self.since = 0, t
        self.margin = max(.5*GiB, self.need/4)
        floor = reserve(total) if total else 0
        growth = 0
        if swap is not None:
            self.swaps.append((t, swap))
            while self.swaps[0][0] < t-WINDOW:
                self.swaps.popleft()
            growth = swap-self.swaps[0][1]
        busy = None not in (idle, cores, own) and idle < .5 and own < (cores-idle)*2/3
        self.low = (t if self.low is None else self.low) if busy else None
        available = idle+own if None not in (idle, own) else 0
        self.after = max(floor, free or 0)+self.need, available
        why = ('memory pressure' if pressure in (2, 4) else 'swap grew over 64 MiB' if growth > GiB/16
               else 'below memory reserve' if free is not None and free < floor else None)
        if why or pressure is None or swap is None:
            self.quiet = None
        else:
            self.quiet = self.quiet if self.quiet is not None else t
            headroom = (free or 0)-floor-self.margin
            fraction = min(1, 2*max(self.dropped_size, self.need)/headroom) if self.bar and rss and total and headroom > 0 else 1
            if self.bar and t-self.quiet >= max(WINDOW, 2*HOLD*fraction):
                self.bar = self.fails = self.until = 0
        if why or busy and t-self.low >= WINDOW:
            if pressure == 4 or t-self.dropped >= WINDOW:
                return self.drop(t, why or 'other programs need the processor', bool(why))
            return
        if t < self.until:
            for i, (new, old) in enumerate(zip((free or 0, available), self.snapshot)):
                self.good[i] = self.good[i]+1 if old and new >= old*4/3 else 0
            if self.fails >= 2 or max(self.good) < 2:
                return
            self.until = 0
        if (self.n < min(pending, self.most) and self.armed is None and self.rate and self.need
                and total and free and free > floor+self.need+self.margin and free >= self.bar
                and idle is not None and idle >= 1 and pressure == 1 and swap is not None and growth <= 0):
            self.n += 1
            self.tried, self.samples, self.armed = free, [], math.inf
            return 'memory and processor available'

# One inode across jobs and profiles. The kernel releases the lock on death.
LOCK = Path(os.environ['PUBLIC'] if WINDOWS else '/tmp')/'nengine-render.lock'
_local = threading.local()

@contextmanager
def render_slot(waiting=None, *, block=True, stop=None):
    if getattr(_local, 'rendering', False):
        yield
        return
    file = open(LOCK, 'a+b') if WINDOWS else os.fdopen(os.open(LOCK, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW, 0o644), 'rb')
    announced = False
    with file:
        while True:
            try:
                if WINDOWS:
                    import msvcrt
                    msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except (BlockingIOError, PermissionError):
                if not block:
                    raise RuntimeError('Another render is using the graphics processor. Try again when it finishes.') from None
                if waiting:
                    waiting()
                elif not announced:
                    print('Waiting for the other render to release the graphics processor.', flush=True)
                    announced = True
                if stop and stop():
                    raise CancelledError('Cancelled while waiting for graphics')
                sleep(.1)
        _local.rendering = True
        try:
            yield
        finally:
            _local.rendering = False

def serve(work, *, orphan=None):
    """Call work on the main thread. A lost parent also ends a busy worker."""
    inbox = queue.SimpleQueue()
    def listen():
        for line in open(0, encoding='utf-8', closefd=False):
            inbox.put(line)
            if not line.strip():
                return
        if orphan:
            orphan()
        os._exit(1)
    threading.Thread(target=listen, daemon=True).start()
    def waiting():
        print('\n'+MARK+'{"text":"Waiting for graphics"}', flush=True)
    while line := inbox.get().strip():
        gpu, unit = json.loads(line)
        with render_slot(waiting) if gpu else nullcontext():
            result = work(unit)
        print('\n'+MARK+json.dumps(dict(result=result), allow_nan=False), flush=True)

class WorkerError(RuntimeError):
    def __init__(self, message, tail, code=None):
        self.message, self.tail, self.code = message, list(tail), code
        super().__init__('\n'.join([message, *self.tail]))

class _Worker:
    def __init__(self, command, env, events):
        flags = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS if WINDOWS else 0
        self.p = subprocess.Popen(command if WINDOWS else ['nice', '-n', '15', *command], env=env, creationflags=flags,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.tail, self.inbox, self.cold, self.cpu = deque(maxlen=20), queue.SimpleQueue(), True, None
        self.reader = threading.Thread(target=self.read, args=(events,), daemon=True)
        self.writer = threading.Thread(target=self.write, daemon=True)
        self.reader.start()
        self.writer.start()

    def write(self):
        try:
            for line in iter(self.inbox.get, None):
                self.p.stdin.write((line+'\n').encode())
                self.p.stdin.flush()
                if not line:
                    break
        except OSError as error:
            self.tail.append(str(error))

    def read(self, events):
        partial = bytearray()
        try:
            for chunk in iter(self.p.stdout.read1, b''):
                self.touch = monotonic()
                partial.extend(chunk)
                if b'\n' not in chunk:
                    continue
                *lines, partial = partial.split(b'\n')
                for line in lines:
                    output = line.decode('utf-8', 'replace').rstrip()
                    if output.startswith(MARK+'{'):
                        events.put((self, json.loads(output[len(MARK):])))
                    elif output:
                        self.tail.append(output)
        except (OSError, ValueError) as error:
            self.tail.append(str(error))
        if partial:
            self.tail.append(partial.decode('utf-8', 'replace'))
        events.put((self, None))

    def close(self, force):
        self.inbox.put(None if force else '')
        if force:
            self.p.kill()
        try:
            self.p.wait(3)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()
        self.writer.join()
        self.reader.join()
        _read(self.p.stdin.close)  # closing can flush into a pipe whose reader already died
        self.p.stdout.close()

class Results(list):
    """Values in submission order with a separate history of worker changes."""

def run(command, units, *, most=None, least=1, every=2.0, memory=None, graphics=False, tell=None,
        timeout=180, cancel=None, progress=None, env=None, size=None):
    """Map independent JSON units in order. Equal limits fix the size. Memory
    is a floor in bytes per worker, intervals are seconds. Graphics accepts a
    predicate. size(unit) gives comparable work, e.g. frame count. Set cancel to stop."""
    most = max(least, (os.cpu_count() or 1)-1) if most is None else most
    if type(least) != int or type(most) != int or not 1 <= least <= most:
        raise ValueError('Use positive, ordered worker limits')
    if any(type(x) not in (float, int) or not 0 < x < math.inf for x in (every, timeout, 1 if memory is None else memory)):
        raise ValueError('Use positive finite intervals and memory')
    if graphics is True:
        most = least = 1
    units = list(units)
    total, done = len(units), 0
    pending, attempts, results = deque(range(total)), [0]*total, Results([None]*total)
    results.log = []
    pool, events = [], queue.Queue()
    host, gov = Host(), Governor(least, most, every, memory)
    start = tick = last = monotonic()
    reason = 'starting'

    def assign(w):
        w.index = i = pending.popleft()
        w.start = w.touch = monotonic()
        w.size = size(units[i]) if size else 1
        if type(w.size) not in (int, float) or not 0 < w.size < math.inf:
            raise ValueError('Use a positive finite size per unit')
        gpu = graphics(units[i]) if callable(graphics) else graphics
        w.inbox.put(json.dumps([gpu, units[i]], allow_nan=False))

    try:
        while done < total:
            if cancel is not None and cancel.is_set():
                raise CancelledError()
            now = monotonic()
            for w in pool:
                w.touch += max(0, now-last-5)
            last = now
            due = now >= tick
            if due:
                readings = host.sample([w.p for w in pool])
                if not done and gov.dropped < 0:
                    gov.start(**readings)
                for w in pool:
                    cpu = host.times.get(w.p.pid)
                    if cpu is not None and cpu != w.cpu:
                        w.cpu, w.touch = cpu, now
                reason = gov.tick(now, total-done, **readings) or reason
                missing = ', '.join(k for k, v in readings.items() if v is None and (pool or k not in ('rss', 'own')))
                if any(host.times.get(w.p.pid) is None for w in pool):
                    missing = (missing+', ' if missing else '')+'worker CPU time'
                tick = now+min(every, timeout/2)
            while pending and len(pool) < gov.n:
                pool.append(_Worker(command, env, events))
                assign(pool[-1])
            if reason or due:
                eta = f'{(now-start)*(total-done)/done:.0f} s left' if done else 'estimating time'
                line = f'Workers {len(pool)}, {done}/{total} done, {eta}'+(', unavailable '+missing if missing else '')
                if reason:
                    line += f', target {gov.n} ({reason})'
                    results.log.append(line)
                if tell:
                    tell(line)
                reason = None
            late = next((w for w in pool if now-w.touch >= timeout), None)
            try:
                w, msg = (late, None) if late else events.get(timeout=min(.1, every, timeout))
            except queue.Empty:
                continue
            if w not in pool:
                continue
            w.touch, i = monotonic(), w.index
            if msg is None:
                pool.remove(w)
                w.close(True)
                failed = 'timed out' if late else f'stopped (exit {w.p.returncode})'
                attempts[i] += 1
                if attempts[i] > 2:
                    raise WorkerError(f'Unit {i} {failed} after 3 attempts', w.tail, None if late else w.p.returncode)
                reason = f'unit {i} {failed}, retry {attempts[i]}'
                gov.drop(now, reason)
                pending.appendleft(i)
            elif 'error' in msg:
                raise WorkerError(msg['error'], w.tail)
            elif 'result' in msg:
                results[i], done = msg['result'], done+1
                reason, w.cold = gov.report(w.touch, w.start, w.cold, w.size), False
                if pending and len(pool) <= gov.n:
                    assign(w)
                else:
                    pool.remove(w)
                    w.close(False)
            elif progress:
                progress(i, msg)
        if tell:
            tell(f'0 workers, {done}/{total} done, 0 s left')
        return results
    finally:
        for w in pool:
            w.close(True)
