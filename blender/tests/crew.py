# SPDX-License-Identifier: MIT
"""Run with Python, optionally setting B to the Blender executable. No rendering."""
import ctypes
import json
import os
from pathlib import Path
import runpy
from shutil import copyfile
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
from time import monotonic, process_time, sleep
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if '--installed' in sys.argv:
    sys.argv.remove('--installed')
    ROOT = Path(os.environ['BLENDER_USER_RESOURCES'])/'extensions'/'user_default'
sys.path.insert(0, str(ROOT))
from nengine import crew
assert Path(crew.__file__).resolve() == (ROOT/'nengine'/'crew.py').resolve()

G = crew.GiB
CALM = dict(total=24*G, free=12*G, pressure=1, swap=0, idle=4, cores=8, own=1, rss=G)
HERE = str(Path(__file__).resolve())


class Readings(unittest.TestCase):
    def test_linux(self):
        files = {
            '/proc/meminfo': 'MemTotal: 8388608 kB\nMemAvailable: 7340032 kB',
            '/sys/fs/cgroup/memory.max': str(4*G),
            '/sys/fs/cgroup/memory.current': str(G),
            '/proc/pressure/memory': 'some avg10=12.0\nfull avg10=3.1',
            '/proc/vmstat': 'pgfault 73\npswpout 21',
            '/proc/stat': 'cpu  2 3 4 5 6 7 8 9 10 11\n',
        }
        with patch.object(crew,'WINDOWS',False), patch.object(sys, 'platform', 'linux'), \
                patch.object(Path, 'read_text', lambda path: files[path.as_posix()]):
            self.assertEqual(crew.memory(), (4*G, 3*G))
            self.assertEqual(crew._pressure(), 2)
            files['/proc/pressure/memory'] = 'some avg10=19.0\nfull avg10=5.1'
            self.assertEqual(crew._pressure(), 4)
            self.assertEqual(crew._cpu(), (5, 44))
            self.assertEqual(crew._swap(), 21*crew.mmap.PAGESIZE)
            files.clear()
            self.assertEqual(crew.memory(), (None, None))

    def test_windows(self):
        def page_files(visit, context):
            for used in (12, 21):
                row = visit.argtypes[1]._type_()
                row.used = used
                visit(None, ctypes.byref(row), None)
            return 1
        def times(handle, start, end, kernel, user):
            kernel._obj.value, user._obj.value = 2*10**7, 10**7
            return 1
        def memory(handle, counters, size):
            counters[2] = 2*G
            return 1
        dll = SimpleNamespace(psapi=SimpleNamespace(EnumPageFilesW=page_files, GetProcessMemoryInfo=memory),
                              kernel32=SimpleNamespace(GetProcessTimes=times))
        with patch.object(crew,'WINDOWS',True), patch.object(ctypes,'windll',dll,create=True), \
                patch.object(ctypes,'WINFUNCTYPE',ctypes.CFUNCTYPE,create=True), patch.object(crew,'_cpu',return_value=(1, 2)):
            child = SimpleNamespace(pid=123, _handle=1)
            self.assertEqual(crew._windows([child], {123: 2}, 2), (33*crew.mmap.PAGESIZE, 2*G, .5))
            for free, pressure in [(4,4),(8,2),(15,1)]:
                with patch.object(crew, 'memory', return_value=(100, free)):
                    self.assertEqual(crew.Host().sample([child])['pressure'], pressure)

    def test_mac_swap(self):
        with patch.object(sys, 'platform', 'darwin'):
            for reading in ['used = 1.50G', 'used = 1536.00M']:
                with patch.object(crew, '_output', return_value=reading):
                    self.assertEqual(crew._swap(), 1.5*G)


def child(folder):
    crew.LOCK = folder/'slot'
    def work(unit):
        n = unit['n']
        action = unit.get('action')
        log = folder/f'unit-{n}'
        with log.open('a') as f:
            print(os.getpid(), file=f)
        attempts = len(log.read_text().splitlines())
        print('unit output', n, flush=True)
        if action == 'cpu':
            end = process_time()+unit['seconds']
            while process_time() < end:
                sum(range(1000))
        if action == 'output':
            for _ in range(15):
                print('.', end='', flush=True)
                sleep(.1)
        if action == 'priority':
            if crew.WINDOWS:
                win = ctypes.windll.kernel32
                return win.GetPriorityClass(ctypes.c_void_p(win.GetCurrentProcess()))
            return os.getpriority(os.PRIO_PROCESS, 0)
        if attempts <= unit.get('failures', 0):
            if action == 'die':
                os._exit(11)
            if action == 'hang':
                sleep(60)
        if action == 'graphics':
            # A nested call to capture must share the worker's lock.
            with crew.render_slot(), (folder/'order').open('a') as f:
                print(n, 'in', file=f, flush=True)
                sleep(.03)
                print(n, 'out', file=f, flush=True)
        if action == 'progress':
            print(crew.MARK+json.dumps(dict(text='working', at=n, of=10)), flush=True)
        sleep(unit.get('delay', 0))
        return n*n
    crew.serve(work)


def parent(folder):
    # The parent owns no cleanup handler. Its real worker script must remove the copy.
    cmd = [sys.executable, '-B', HERE, 'worker', '--', str(folder), 'probe:work', '1']
    if ROOT != Path(HERE).parents[1]:
        cmd.append('--installed')
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                            env={**os.environ, 'TMPDIR':str(folder)})
    print('[false, 0]', file=proc.stdin, flush=True)
    print(proc.stdout.readline().strip(), flush=True)
    proc.wait(15)


def probe(*_):
    print('working', flush=True)
    sleep(10)


def blender_child(path):
    import bpy
    from nengine import capture, resources
    from nengine.job import Job
    assert resources.probeHardware().cpuAuditWorkers >= 1
    crew.LOCK = Path(path).with_suffix('.lock')
    def locked(*args, **kwargs):
        return crew._local.rendering
    stub = SimpleNamespace(app=SimpleNamespace(background=False), context=bpy.context, path=bpy.path,
                           ops=SimpleNamespace(render=SimpleNamespace(render=locked)))
    with patch.object(capture, 'bpy', stub), patch.object(capture.output, 'assemble_png_wav_mp4', locked):
        assert capture._render() and capture.encode([], None, None)
        assert not crew._local.rendering
        taken, release = threading.Event(), threading.Event()
        def hold():
            with crew.render_slot():
                taken.set()
                release.wait(5)
        holder = threading.Thread(target=hold)
        holder.start()
        try:
            assert taken.wait(2)
            for call in (capture._render, lambda **kw:capture.encode([], None, None, **kw)):
                stub.app.background = False
                with unittest.TestCase().assertRaisesRegex(RuntimeError, 'Another render'):
                    call()
                stub.app.background = True
                with unittest.TestCase().assertRaises(crew.CancelledError):
                    call(stop=lambda:True)
            stop = iter([False, True])
            assert capture.render_frames(Path(path).parent, first=1, last=1, stop=lambda:next(stop)) == []
        finally:
            release.set()
            holder.join()
    scene = bpy.context.scene
    # Only the result path runs inside this Blender. No nested Blender here.
    result = crew.Results()
    result.log = ['Workers 2, 1/8 done, target 1 (memory pressure)']
    with patch.object(crew, 'run', return_value=result):
        job = Job([('checks.run:look', 2)], {})
        assert job.wait()
        job.close()
    assert result.log[0] in bpy.data.texts[scene['ne_worker_report']].as_string()
    cube = next(ob for ob in scene.objects if ob.type == 'MESH')
    cube.location.x = 0
    cube.keyframe_insert(data_path='location', frame=1)
    cube.location.x = 4
    cube.keyframe_insert(data_path='location', frame=5)
    bpy.ops.wm.save_as_mainfile(filepath=path, copy=True, check_existing=False)
    def sample(frame):
        scene.frame_set(frame)
        return [frame, cube.location.x, os.getpid(), scene.as_pointer()]
    crew.serve(sample)


class Decisions(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.g = crew.Governor(1, 3, 2, None)

    def step(self, dt=2, **overrides):
        self.now += dt
        return self.g.tick(self.now, 100, **{**CALM, **overrides})

    def grow(self):
        self.g.report(1, 0, True)
        self.step()
        self.assertEqual(self.g.n, 1)
        self.g.report(3, 2, False)
        self.step()
        self.assertEqual(self.g.n, 2)

    def test_start(self):
        for limit, changes in [(5, {}), (1, dict(pressure=2)), (2, dict(cores=5)),
                               (3, dict(idle=2.8)), (1, dict(free=4*G)),
                               (2, dict(free=5*G, rss=None)), (3, dict(free=8*G, rss=2*G))]:
            g = crew.Governor(1, 5, 2, None)
            g.start(**{**CALM, 'cores':12, 'idle':6, **changes})
            self.assertEqual(g.n, limit, changes)
            g.start(**{**CALM, 'cores':12, 'idle':0, 'free':3*G})
            self.assertEqual(g.n, limit, 'a later bad reading takes nobody away')
            g.start(**{**CALM, 'cores':12, 'idle':6})
            self.assertEqual(g.n, 5, 'a later good reading repairs a bad first one')
        g = crew.Governor(1, 5, 2, 4*G)
        g.start(**CALM)
        self.assertEqual(g.n, 3)

    def test_small_workers_recover(self):
        tiny = 12*2**20
        self.g.report(1, 0, False)
        self.step(rss=tiny)
        for _ in range(2):
            self.step(dt=10, rss=tiny, pressure=2, free=3.8*G)
            self.assertEqual(self.g.n, 1)
            for _ in range(5):
                self.step(rss=tiny, free=4.7*G)
            self.assertEqual(self.g.n, 1)
            self.step(rss=tiny, free=4.7*G)
            self.assertEqual(self.g.n, 2)

    def test_memory(self):
        self.g.report(1, 0, False)
        self.step(free=7*G, rss=4*G)
        self.assertEqual(self.g.n, 1)
        self.assertEqual(self.g.need, 4*G)
        self.step()
        self.assertEqual(self.g.n, 2)
        self.assertIn('reserve', self.step(free=3*G))
        self.assertEqual(self.g.n, 1)
        self.step()
        self.assertEqual(self.g.n, 1)
        self.step()
        self.assertEqual(self.g.n, 2)
        self.step(pressure=4)
        self.assertEqual(self.g.n, 1)
        for _ in range(120):
            self.step()
        self.assertEqual(self.g.n, 1)
        self.step()
        self.assertEqual(self.g.n, 2)

    def test_other_work(self):
        self.grow()
        for _ in range(10):
            self.step(idle=.2, own=6)
        for _ in range(5):
            self.step(idle=.2, own=1)
        self.assertEqual(self.g.n, 2)
        self.assertIn('processor', self.step(idle=.2, own=1))
        self.assertEqual(self.g.n, 1)
        self.step()
        self.step()
        self.assertEqual(self.g.n, 2)

    def test_swap(self):
        self.grow()
        self.step(swap=64*2**20)
        self.assertEqual(self.g.n, 2)
        self.assertIn('swap', self.step(swap=65*2**20))
        self.assertEqual(self.g.n, 1)
        for _ in range(6):
            self.step(swap=65*2**20, free=20*G)
        self.assertEqual(self.g.n, 2)

    def test_missing_and_invalid(self):
        self.g.report(1, 0, False)
        for overrides in [dict(pressure=None), dict(free=25*G), dict(idle=-1), dict(swap=None), dict(free=None), dict(idle=float('nan'))]:
            self.step(**overrides)
            self.assertEqual(self.g.n, 1)
        self.step()
        self.assertEqual(self.g.n, 2)
        self.step(pressure=2, swap=None, idle=None)
        self.assertEqual(self.g.n, 1)

    def test_sleep(self):
        self.grow()
        self.step(idle=.1)
        self.step(dt=600, idle=.1, pressure=4)
        self.step(idle=.1)
        self.assertEqual(self.g.n, 2)

    def test_gain(self):
        for seconds, want in [(2, 1), (1.6, 2)]:
            self.now, self.g = 0, crew.Governor(1, 3, 2, None)
            self.grow()
            self.g.report(5, 4, False)
            self.g.report(6, 4, True)
            self.g.report(7, 5, False)
            for i in range(3):
                self.g.report(7+i+seconds, 7+i, False)
            self.assertEqual(self.g.n, 2)
            self.g.report(10+seconds, 10, False)
            self.assertEqual(self.g.n, want)

    def test_mixed_work(self):
        for sizes, expected in [(False, 2), (True, 1)]:
            g = crew.Governor(1, 2, 2, None)
            g.report(1, 0, False)
            g.tick(2, 100, **CALM)
            g.report(3, 2, True)
            for work in (2, 8, 4, 6):
                g.report(3+work*2, 3, False, work if sizes else 1)
            self.assertEqual(g.n, expected)
        # A single cheap baseline should not make a varied but useful trial look slow.
        g = crew.Governor(2, 3, 2, None)
        g.report(1, 0, False)
        g.report(3, 1, False)
        g.tick(4, 100, **CALM)
        g.report(5, 4, True)
        for i in range(6):
            g.report(8+i, 5+i, False)
        self.assertEqual(g.n, 3)


class Processes(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.command = [sys.executable, '-B', HERE, 'child', temp.name]
        if ROOT != Path(HERE).parents[1]:
            self.command.append('--installed')
        self.log = []

    def run_units(self, units, **kwargs):
        return crew.run(self.command, units, tell=self.log.append, **kwargs)

    def pids(self, n):
        return list(map(int, (self.folder/f'unit-{n}').read_text().splitlines()))

    def test_order_and_reuse(self):
        units = [dict(n=n, delay=.08 if n == 0 else .01) for n in range(27)]
        for k, limits in enumerate([(1, 1), (3, 3), (1, 3)]):
            self.log.clear()
            with patch.object(crew.Host, 'sample', side_effect=lambda children: CALM if children else {**CALM, 'pressure':2}):
                got = self.run_units(units, least=limits[0], most=limits[1], every=.02)
            self.assertEqual(got, [u['n']**2 for u in units])
            ids = [self.pids(n)[k] for n in range(len(units))]
            if k < 2:
                self.assertEqual(len(set(ids)), limits[0])
            else:
                self.assertGreater(len(set(ids)), 1, self.log)
            self.assertIn('27/27', self.log[-1])
        self.assertEqual(self.run_units([dict(n=3), dict(n=1), dict(n=2)]), [9, 1, 4])

    def test_few_parts(self):
        seen = []
        def size(unit):
            seen.append(unit['n'])
            return unit['n']+1
        with patch.object(crew.Host, 'sample', return_value=CALM):
            result = self.run_units([dict(n=i, delay=.1) for i in range(3)], most=3, size=size)
        self.assertEqual(result, [0, 1, 4])
        self.assertEqual(seen, [0, 1, 2])
        self.assertEqual(len({self.pids(i)[0] for i in range(3)}), 3)
        self.assertIn('Workers 3', result.log[0])

    def test_priority(self):
        value, = self.run_units([dict(n=0, action='priority')])
        if crew.WINDOWS:
            self.assertEqual(value, subprocess.BELOW_NORMAL_PRIORITY_CLASS)
        else:
            parent_priority = os.getpriority(os.PRIO_PROCESS, 0)
            self.assertGreaterEqual(value, min(19, parent_priority+15))

    def test_busy_or_talking(self):
        self.assertEqual(self.run_units([dict(n=2, action='cpu', seconds=1.35)], timeout=.6), [4])
        with patch.object(crew.Host, 'sample', return_value=CALM):
            self.assertEqual(self.run_units([dict(n=3, action='output')], timeout=.6), [9])
        self.assertFalse(any('retry' in line for line in self.log))

    def test_graceful_drop(self):
        counts = []
        def sample(children):
            counts.append(len(children))
            return {**CALM, 'pressure':4 if len(children) > 1 else 1}
        with patch.object(crew.Host, 'sample', side_effect=sample):
            # The second worker must still be busy when the first reports.
            units = [dict(n=i, delay=.5 if i == 1 else .05) for i in range(18)]
            got = self.run_units(units, most=2, every=.02)
        self.assertIn(2, counts)
        self.assertEqual(counts[-1], 1)
        self.assertEqual(got, [i*i for i in range(18)])
        self.assertFalse(any('retry' in line for line in self.log), self.log)
        self.assertTrue(all(len(self.pids(i)) == 1 for i in range(18)))
        self.assertTrue(any('pressure' in line for line in self.log))

    def test_large_message_and_noise(self):
        script = 'from nengine.crew import serve; print("NEngine details"*15000, flush=True); serve(lambda data: data)'
        units = ['long line '*50000, None, [], dict(line='first\nsecond', numbers=[0, -5, 1.2])]
        env = dict(os.environ, PYTHONPATH=str(ROOT))
        self.assertEqual(crew.run([sys.executable, '-B', '-c', script], units, most=1, env=env, timeout=2), units)

    def test_parent_killed_with_scene(self):
        folder = self.folder/'nengine_fixture'
        folder.mkdir()
        (folder/'inputs.json').write_text('{}')
        (folder/'scene.blend').write_text('test copy')
        cmd = [*self.command[:3], 'parent', str(folder), *self.command[5:]]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(proc.stdout.readline().strip(), 'working')
        finally:
            proc.kill()
            proc.wait()
            proc.stdout.close()
        end = monotonic()+3
        while folder.exists() and monotonic() < end:
            sleep(.02)
        self.assertFalse(folder.exists())

    def test_retries(self):
        for n, action in enumerate(('die', 'hang')):
            self.assertEqual(self.run_units([dict(n=n, action=action, failures=2)], timeout=.5), [n*n])
            self.assertEqual(len(self.pids(n)), 3)
            with self.assertRaisesRegex(RuntimeError, f'(?s)Unit 0 .*3 attempts.*unit output {n+2}'):
                self.run_units([dict(n=n+2, action=action, failures=3)], timeout=.5)
            self.assertEqual(len(self.pids(n+2)), 3)

    def test_cancel(self):
        cancel, reported = threading.Event(), set()
        def progress(i, message):
            reported.add(i)
            if len(reported) == 2:
                cancel.set()
        with self.assertRaises(crew.CancelledError):
            self.run_units([dict(n=n, action='progress', delay=4) for n in range(2)],
                           least=2, most=2, cancel=cancel, progress=progress)
        self.assertEqual(reported, {0, 1})
        if not crew.WINDOWS:
            for n in reported:
                with self.assertRaises(ProcessLookupError):
                    os.kill(self.pids(n)[0], 0)
        self.assertEqual(self.run_units([dict(n=7)]), [49])

    def test_parent_exit(self):
        proc = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            print(json.dumps([False, dict(n=7, delay=60)]), file=proc.stdin, flush=True)
            self.assertIn('unit output', proc.stdout.readline())
            proc.stdin.close()
            self.assertEqual(proc.wait(5), 1)
        finally:
            proc.kill()
            proc.wait()
            proc.stdin.close()
            proc.stdout.close()

    def test_lock(self):
        # A second program holds the slot. Simulate its death without releasing it.
        other = subprocess.Popen([*self.command[:3], 'lock', *self.command[4:]], stdout=subprocess.PIPE)
        try:
            self.assertEqual(other.stdout.readline(), b'locked\n')
            def release(i, message):
                self.assertIn('graphics', message['text'])
                other.kill()
                other.wait()
            self.assertEqual(self.run_units([dict(n=1)], graphics=True, progress=release, timeout=2), [1])
            self.assertIsNotNone(other.returncode)
        finally:
            other.kill()
            other.wait()
            other.stdout.close()
        units = [dict(n=n, action='graphics') for n in range(5)]
        self.run_units(units, least=3, most=3, graphics=lambda u: u.get('action') == 'graphics')
        lines = (self.folder/'order').read_text().splitlines()
        self.assertEqual(len(lines), 10)
        self.assertEqual([s.replace(' in', ' out') for s in lines[::2]], lines[1::2])

    def test_unavailable(self):
        with patch.object(crew.Host, 'sample', return_value={**CALM, 'swap':None}):
            self.assertEqual(self.run_units([dict(n=1)]), [1])
        self.assertTrue(any('unavailable' in line and 'swap' in line for line in self.log))

    def test_validation(self):
        for bad in [dict(least=0), dict(most=0), dict(least=2, most=1), dict(memory=-1), dict(every=float('nan')), dict(timeout=0)]:
            with self.assertRaises(ValueError):
                crew.run([], [], **bad)
        self.assertEqual(crew.run([], []), [])
        with self.assertRaisesRegex(ValueError, 'positive finite size'):
            self.run_units([dict(n=1)], size=lambda _:0)

    @unittest.skipUnless(os.environ.get('B'), 'Set B for the single Blender worker')
    def test_blender(self):
        path = self.folder/'fixture.blend'
        cmd = [os.environ['B'], '--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1',
               '-t', '2', '--disable-autoexec', '--python', HERE, '--', 'blender-child', str(path)]
        if ROOT != Path(HERE).parents[1]:
            cmd.append('--installed')
        start = monotonic()
        samples = crew.run(cmd, [5, 1, 5], most=1, timeout=30, tell=self.log.append)
        self.assertEqual([s[:2] for s in samples], [[5, 4], [1, 0], [5, 4]])
        self.assertEqual(len({tuple(s[2:]) for s in samples}), 1)
        print(f'Same scene, three frame reads in {monotonic()-start:.2f} s')
        if sys.version_info >= (3, 10):
            self.check_job(path)

    def check_job(self, path):
        # Exercise the real worker script with only one Blender at a time.
        app = SimpleNamespace(binary_path=os.environ['B'], tempdir=str(self.folder), handlers=SimpleNamespace(persistent=lambda f:f))
        with patch.dict(sys.modules, bpy=SimpleNamespace(app=app)):
            from nengine.job import Job, running
            entered = threading.Event()
            def background(command, units, **options):
                options['progress'](0, dict(text='Working', at=1, of=2, ready=['bones']))
                entered.set()
                options['cancel'].wait(5)
            with patch.object(crew, 'run', side_effect=background) as mock:
                job = Job([('ui.output.finish_job:process', 2)], {})
                self.assertTrue(entered.wait(2))
                self.assertTrue(job.poll())
                self.assertNotIn('bones', job.ready)
                self.assertTrue(mock.call_args.kwargs['graphics'])
                job.close()
                job.close()
                self.assertFalse(job.poll())
                self.assertEqual(job.state, 'cancelled')
                self.assertFalse(job.folder.exists())
            with patch.object(crew, 'run', side_effect=RuntimeError('Worker failed')):
                job = Job([('scene.movements:play', 1)], {})
                self.assertFalse(job.wait())
                self.assertEqual(job.error, 'Worker failed')
                self.assertNotIn(job, running)
            with patch.object(crew, 'run', side_effect=crew.WorkerError('Unit failed', ['last line'], 12)):
                job = Job([('scene.movements:play', 1)], {})
                self.assertFalse(job.wait())
                self.assertEqual(job.tail, ['last line'])
                self.assertEqual(job.error, 'A background Blender stopped with code 12. The computer may be short of memory.')
            scene = dict(scene='Scene', scripts=False, first=1, last=5)
            start = monotonic()
            job = Job([('checks.run:look', 2, 1)], scene, {'scene.blend': lambda dest: copyfile(path, dest)})
            try:
                self.assertTrue(job.wait(), job.error)
                self.assertEqual(job.share, 1)
                self.assertIn('2/2', job.text)
                for i in range(2):
                    report = json.loads((job.folder/f'found_{i}.json').read_text())
                    self.assertTrue(report['gates'])
                print(f'Five-frame scene check in {monotonic()-start:.2f} s')
            finally:
                job.close()
            self.assertNotIn(job, running)

            inputs = dict(activity='cat', options={}, first_second=0, seconds=.1, start=1, step=1, location=[0, 0, 0], fps=24)
            broken = Job([('scene.activity_job:calculate', 1)], {**inputs, 'activity':'not_an_activity'})
            self.assertFalse(broken.wait())
            self.assertIn('KeyError', broken.error)
            self.assertTrue(any('Traceback' in line for line in broken.tail), broken.tail)
            job = Job([('scene.activity_job:calculate', 1)], inputs)
            try:
                self.assertTrue(job.wait(), job.error)
                self.assertNotIn('Workers', job.text)
                self.assertRegex(job.text, r'\d+ s$')
                self.assertTrue((job.folder/'take.blend').is_file())
            finally:
                job.close()


if __name__ == '__main__':
    if 'blender-child' in sys.argv:
        blender_child(sys.argv[-1])
    elif sys.argv[1:2] == ['child']:
        child(Path(sys.argv[-1]))
    elif sys.argv[1:2] == ['parent']:
        parent(Path(sys.argv[-1]))
    elif sys.argv[1:2] == ['worker']:
        sys.modules['nengine.probe'] = SimpleNamespace(work=probe)
        runpy.run_path(str(ROOT/'nengine'/'worker.py'), run_name='__main__')
    elif sys.argv[1:2] == ['lock']:
        crew.LOCK = Path(sys.argv[-1])/'slot'
        with crew.render_slot():
            print('locked', flush=True)
            sleep(60)
    else:
        unittest.main()
