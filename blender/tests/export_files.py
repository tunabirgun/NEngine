# SPDX-License-Identifier: MIT
"""Exercise both filesystem paths with competing writes and failed operations."""
from contextlib import nullcontext
import errno
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

if 'nengine' in sys.modules:
    from nengine.ui.output import files
else:
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'nengine/ui/output'))
    import files

with TemporaryDirectory() as root:
    root=Path(root)
    def unsupported():
        return patch.object(files.os,'link',side_effect=OSError(errno.ENOTSUP,'No links'))
    def refuses(exc, func, *args):
        try:
            func(*args)
        except exc:
            return
        raise AssertionError('unexpected replacement')

    for i, mode in enumerate((nullcontext(), unsupported())):
        with mode:
            target = root/f'master{i}.mp4'
            part = root/f'tmp{i}.mp4'
            part.write_bytes(b'complete')
            files.publish(part,target)
            assert target.read_bytes()==b'complete'
            second = root/f'other{i}.mp4'
            second.write_bytes(b'new')
            refuses(FileExistsError, files.publish, second, target)
            assert target.read_bytes()==b'complete' and second.read_bytes()==b'new'
            files.publish(second,target,True)
            assert target.read_bytes()==b'new' and not second.exists()
    print('PASS link and fallback, same destination, explicit replacement')
    with unsupported():
        pending = root/'finished.wav'
        scratch = root/'part.wav'
        scratch.write_bytes(b'wav file')
        with patch.object(files,'copyfileobj',side_effect=OSError(errno.ENOSPC,'disk full')):
            refuses(OSError, files.publish, scratch, pending)
        assert not pending.exists() and scratch.read_bytes()==b'wav file'
        def changed(*args):
            pending.write_bytes(b'other render')
            raise OSError(errno.EIO,'not ours')
        with patch.object(files,'copyfileobj',side_effect=changed):
            refuses(OSError, files.publish, scratch, pending)
        assert pending.read_bytes()==b'other render'
        print('PASS no empty target after failure, competing writer preserved')
        alias = root/'alias'
        alias.symlink_to(pending)
        refuses(FileExistsError,files.publish,scratch,alias)
        assert alias.is_symlink() and pending.read_bytes()==b'other render'
        print('PASS existing link refused')
        copy_stream = files.copyfileobj
        for succeeds in (True,False):
            occupied = root/f'finished-{succeeds}.mp4'
            competitor = root/f'other-{succeeds}.mp4'
            competitor.write_bytes(b'competing movie')
            def race(*args):
                competitor.replace(occupied)
                if not succeeds:
                    raise OSError(errno.EIO,'destination changed')
                copy_stream(*args)
            with patch.object(files,'copyfileobj',side_effect=race):
                refuses(FileExistsError if succeeds else OSError,files.publish,scratch,occupied)
            assert occupied.read_bytes()==b'competing movie'
        print('PASS competing publication during successful and failed copy')
