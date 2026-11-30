"""Compile and execute the opt-in macOS owned-window capture helper."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid

from smoke_build import (
    digest_file,
    preparation_lock,
)  # Imported after open_demo installs desktop path.

WINDOW_KINDS = frozenset({'recording', 'window-still'})


def compile_helper(repo):
    if sys.platform != 'darwin':
        raise ValueError('Native window capture is available only on macOS')
    source = repo / 'scripts/demo/window_capture.swift'
    dist = repo / 'dist'
    dist.mkdir(exist_ok=True)
    if dist.resolve(strict=True) != dist:
        raise ValueError('Canonical native capture build directory required')
    with preparation_lock(dist):
        compiler = subprocess.check_output(['xcrun', 'swiftc', '--version'], timeout=20)
        sdk = subprocess.check_output(['xcrun', '--show-sdk-version'], timeout=20)
        key = hashlib.sha256(source.read_bytes() + compiler + sdk).hexdigest()
        binary = dist / 'demo-window-capture'
        stamp = dist / 'demo-window-capture.json'
        if binary.is_symlink() or stamp.is_symlink():
            raise ValueError('Native capture helper aliases refused')
        try:
            if json.loads(stamp.read_text()) == {'key': key, 'binary': digest_file(binary)}:
                return binary
        except (OSError, ValueError):
            pass
        # Same worktree-local compiled-and-stamped pattern as native_observer.swift.
        temporary = dist / ('demo-window-capture-' + str(uuid.uuid4()))
        subprocess.run(
            ['xcrun', 'swiftc', '-parse-as-library', str(source), '-o', str(temporary)],
            check=True,
            timeout=90,
        )
        if hashlib.sha256(source.read_bytes() + compiler + sdk).hexdigest() != key:
            raise ValueError('Native capture helper changed during compilation')
        os.replace(temporary, binary)
        temporary_stamp = dist / ('demo-window-capture-stamp-' + str(uuid.uuid4()))
        with temporary_stamp.open('x') as output:
            json.dump({'key': key, 'binary': digest_file(binary)}, output)
        os.replace(temporary_stamp, stamp)
        return binary


def invoke(helper, arguments, done, timeout):
    """Keep the helper on an owned lifetime pipe and reap it on interruption."""
    if done.is_set():
        raise RuntimeError('Native capture cancelled before launch')
    with tempfile.TemporaryFile() as logs:
        with subprocess.Popen(
            [str(helper), *arguments], stdin=subprocess.PIPE, stdout=logs, stderr=logs
        ) as child:
            try:
                deadline = time.monotonic() + timeout
                while child.poll() is None:
                    if done.wait(0.05) or time.monotonic() >= deadline:
                        raise RuntimeError(
                            'Native capture interrupted or timed out; no output published'
                        )
            finally:
                if child.poll() is None:
                    # EOF stops only this helper. The Popen handle supplies no adoption authority.
                    child.stdin.close()
                    try:
                        child.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=2)
        logs.seek(0)
        text = logs.read(1200).decode(errors='replace').strip()
    if child.returncode:
        raise ValueError(text or 'The native capture helper refused or exited')
    return json.loads(text) if text else None


def check_permission(helper, done, request=False):
    args = ['preflight', *(['--request'] if request else [])]
    invoke(helper, args, done, 40 if request else 8)


def capture_window(helper, run, done, step, path):
    child = run.child
    if child is None or child.poll() is not None or not run.boot:
        raise ValueError('A live admitted demo child is required for window capture')
    if (
        not run.descriptor.get('demoReplayPort')
        or run.binary.parent != run.bundle / 'Contents/MacOS'
    ):
        raise ValueError('Native capture requires the owned demo bundle')
    identity = run.http('/identity')
    if (identity.get('runId'), identity.get('boot'), identity.get('pid')) != (
        run.id,
        run.boot,
        child.pid,
    ):
        raise ValueError('Native window capture lost its authenticated demo process identity')
    duration = step.get('durationMs', 0)
    info = invoke(
        helper,
        [step['kind'], str(child.pid), str(run.binary), str(path), str(duration)],
        done,
        duration / 1000 + 25,
    )
    if child.poll() is not None or done.is_set():
        raise RuntimeError('The owned demo child ended before capture publication')
    actual = path.lstat()
    if (
        not path.is_file()
        or path.is_symlink()
        or actual.st_nlink != 1
        or not 1 <= actual.st_size <= 128 * 1024 * 1024
    ):
        raise ValueError('Native capture file missing, aliased or out of bounds')
    bounds = {'width': 4096, 'height': 4096}
    if step['kind'] == 'recording':
        bounds['durationMs'] = duration + 2000
    if (
        not isinstance(info, dict)
        or info.keys() != bounds.keys()
        or any(
            type(info[key]) is not int or not 1 <= info[key] <= limit
            for key, limit in bounds.items()
        )
    ):
        raise ValueError('Native capture metadata is incomplete or out of bounds')
    return info
