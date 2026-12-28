# SPDX-License-Identifier: GPL-3.0-or-later
"""Publish a completed render beside its destination without clobbering other work."""
import errno
import os
from shutil import copyfileobj


def publish(part, target, overwrite=False):
    """Use a hard link where possible. Both paths must be on the same volume."""
    if overwrite:
        os.replace(part, target)
        return
    try:
        os.link(part, target)
        return
    except (NotImplementedError, AttributeError):
        pass
    except OSError as exc:
        if exc.errno not in (errno.ENOSYS, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EPERM,
                             errno.EACCES, errno.EINVAL, errno.EMLINK, errno.EXDEV):
            raise
    # Filesystems without hard links cannot publish this way atomically.
    # Write only through an exclusive handle. A simultaneous move to this
    # path must never be overwritten by a later rename.
    with part.open('rb') as source:
        destination = target.open('xb')
        identity = os.fstat(destination.fileno())
        expected = os.fstat(source.fileno()).st_size
        written = 0
        try:
            with destination:
                try:
                    copyfileobj(source, destination, 1024*1024)
                    destination.flush()
                    os.fsync(destination.fileno())
                finally:
                    written = destination.tell()
            current = target.lstat()
            if not os.path.samestat(identity, current):
                raise FileExistsError(target)
            if written != expected or current.st_size != expected:
                raise OSError('Could not copy the complete output file')
        except BaseException:
            try:
                current = target.lstat()
                if os.path.samestat(identity, current) and current.st_size == written:
                    target.unlink()
            except FileNotFoundError:
                pass
            raise
