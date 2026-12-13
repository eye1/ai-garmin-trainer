#!/usr/bin/env python3
"""Render a reviewed demo scene through the owned ordinary Outbeat app."""

import argparse
import contextlib
import json
import os
import shutil
import struct
import subprocess
import sys
import time
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

from open_demo import absolute_overlays, open_demo, stop_event
from native_smoke import REPO, canonical
from ordinary_smoke import private_directory
import smoke_resources as resources
from window_capture import WINDOW_KINDS, capture_window, check_permission, compile_helper

WAITED = {
    'plan-tab': 'plan-state',
    'history-week': 'history-week-state',
    'health-period': 'health-period-state',
    'progress-period': 'progress-period-state',
    'readout': 'readout-state',
    'enlarge': 'enlarge-state',
    'route-metric': 'route-metric-state',
}
WAITED_ARGS = {
    'plan-tab': ('tab',),
    'history-week': (),
    'health-period': ('period',),
    'progress-period': ('period',),
    'readout': (),
    'enlarge': ('widget',),
    'route-metric': ('metric',),
}
MAP_STATE_DEADLINE_SECONDS = 900
MAP_STATE_POLL_SECONDS = 2

VIEWS = {
    'trainer': 'Trainer',
    'activities': 'Activities',
    'health': 'Health',
    'sleep': 'Health',
    'training-plan': 'Plan',
    'progress': 'Plan',
}


def load_scene(path, only, overlays=()):
    flags = [part for overlay in absolute_overlays(overlays) for part in ('--overlay', overlay)]
    result = subprocess.run(
        [str(REPO / 'node_modules/.bin/tsx'), str(REPO / 'scripts/demo/scene.ts'), str(path)]
        + flags
        + ([only] if only is not None else []),
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode:
        raise ValueError(result.stderr.strip()[-1800:] or f'{path}: scene validation failed')
    return json.loads(result.stdout)


def actions(scene, only):
    for index, step in enumerate(scene['steps']):
        if step['type'] != 'capture' or only is None or step['name'] == only:
            yield index, step
        if step['type'] == 'capture' and only is not None and step['name'] == only:
            return


def frame_count(step):
    return (step['durationMs'] * step['fps'] + 500) // 1000


def filenames(step):
    name = step['name']
    if step['kind'] in ('still', 'window-still'):
        return [name + '.png']
    if step['kind'] == 'recording':
        return [name + '.mp4']
    count = frame_count(step)
    width = 4 if count > 999 else 3
    return [f'{name}-{index:0{width}d}.jpg' for index in range(count)]


@contextlib.contextmanager
def exclusive_output(path, names):
    """Check every planned name before launch, then pin the actual output directory."""
    if path is None:
        yield None
        return
    if path == '':
        raise ValueError('--out requires an existing local directory')
    folder = Path(os.path.abspath(path))
    fd = os.open(canonical(folder), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for name in names:
            try:
                os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            raise ValueError(f'--out conflict: {folder / name}')
        yield folder, fd
    finally:
        os.close(fd)


def create_output(output, name):
    folder, fd = output
    if fd is None:
        return (folder / name).open('xb')
    if not os.path.samestat(folder.lstat(), os.fstat(fd)):
        raise ValueError('--out directory changed during render')
    return open(
        name,
        'xb',
        opener=lambda path, flags: os.open(
            path,
            flags | os.O_NOFOLLOW,
            0o600,
            dir_fd=fd,
        ),
    )


def png_size(path):
    with path.open('rb') as source:
        header = source.read(24)
    if not header.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'):
        raise ValueError('Expected native snapshot PNG')
    return struct.unpack('>II', header[16:24])


class SceneRenderer:
    def __init__(self, run, replay, done, window_helper=None):
        self.run = run
        self.replay = replay
        self.done = done
        self.window_helper = window_helper

    def check_running(self):
        if self.done.is_set() or self.run.child.poll() is not None:
            raise RuntimeError('Scene stopped; retained run evidence')

    def send(self, action, **data):
        self.check_running()
        return self.run.command({'type': 'demo', 'step': {'action': action, **data}})

    def navigate(self, view):
        current = self.run.command({'type': 'observe'})['view']
        if current != VIEWS[view]:
            if current != 'Trainer':
                self.run.command({'type': 'click', 'target': 'Back to chat'})
                self.run.wait(lambda state: state['view'] == 'Trainer', 'Trainer')
            if view != 'trainer':
                self.run.command({'type': 'click', 'target': VIEWS[view]})
                self.run.wait(lambda state: state['view'] == VIEWS[view], VIEWS[view])
        if view == 'sleep':
            self.wait_for('panel-state', view=view)
            self.send('panel', view=view)
        elif view == 'progress':
            self.send('panel', view=view)
            self.wait_for('panel-state', view=view)

    def wait_for(self, action, **data):
        slow = action in ('chat-state', 'chat-pending-state')
        deadline = time.monotonic() + (
            MAP_STATE_DEADLINE_SECONDS if action == 'map-state' else 60 if slow else 8
        )
        while time.monotonic() < deadline:
            if slow:
                with self.replay.replay.lock:
                    latest = list(self.replay.replay.log[-20:])
                if any(entry['outcome'] == 'no-match' for entry in latest):
                    raise ValueError(
                        'demo_script_no_match: No scripted answer matches this question'
                    )
            if self.send(action, **data)['ready']:
                return
            self.done.wait(MAP_STATE_POLL_SECONDS if action == 'map-state' else 0.1)
        raise TimeoutError(f'Demo {action} did not settle')

    def apply(self, step):
        self.check_running()
        action = step['type']
        args = {key: value for key, value in step.items() if key != 'type'}
        if action == 'settle':
            self.done.wait(step['durationMs'] / 1000)
        elif action == 'navigate':
            self.navigate(step['view'])
        elif action == 'activity':
            self.send('activity-find', id=step['garminId'])
            self.wait_for('activity-listed')
            self.send('activity-select')
            self.wait_for('activity-state', id=step['garminId'])
            self.send('activity-tidy')
        elif action == 'map-control':
            self.wait_for('map-state', expect='mapbox')
            self.send(action, **args)
            self.wait_for('map-state', expect='mapbox')
        elif action == 'map-state':
            self.wait_for('map-state', expect=step['expect'])
        elif action in WAITED:
            self.send(action, **args)
            self.wait_for(WAITED[action], **{key: args[key] for key in WAITED_ARGS[action]})
        elif action == 'activity-search':
            self.search(step['text'])
        elif action == 'chat-submit':
            self.send(action)
            self.wait_for('chat-pending-state' if step['until'] == 'pending' else 'chat-state')
        elif action == 'chat-answer':
            self.wait_for('chat-state')
        else:
            self.send(action, **args)

    def search(self, text):
        self.send('activity-search', text=text)
        self.wait_for('activity-search-state')

    def snapshot(self):
        response = self.send('snapshot')
        path = canonical(response['capture'])
        if path.parent != self.run.root / 'screenshots':
            raise ValueError('Snapshot does not belong to this run')
        return path

    def capture(self, step, destination):
        filename, *rest = filenames(step)
        if step['kind'] in WINDOW_KINDS:
            if self.window_helper is None:
                raise ValueError('Native window capture was not opted in')
            self.check_running()
            with TemporaryDirectory(prefix='window-capture-', dir=self.run.root / 'tmp') as tmp:
                path = Path(tmp) / filename
                info = capture_window(self.window_helper, self.run, self.done, step, path)
                with path.open('rb') as raw, create_output(destination, filename) as output:
                    shutil.copyfileobj(raw, output)
            result = {
                'name': step['name'],
                'kind': step['kind'],
                'files': [filename],
                'size': [info['width'], info['height']],
                'encoder': 'ScreenCaptureKit',
            }
            if step['kind'] == 'recording':
                result.update(codec='h264', durationMs=info['durationMs'])
            return result
        if step['kind'] == 'still':
            source = self.snapshot()
            size = png_size(source)
            with source.open('rb') as raw, create_output(destination, filename) as output:
                shutil.copyfileobj(raw, output)
            source.unlink()
            return {'name': step['name'], 'kind': 'still', 'files': [filename], 'size': size}
        files = [filename, *rest]
        width = step['width']
        size = None
        for index, name in enumerate(files):
            pace = step.get('pace')
            fraction = index / max(1, len(files) - 1) if len(files) > 1 else 1
            if pace and pace['kind'] in ('typing', 'activity-search'):
                text = pace['text']
                typed = text[: int(len(text) * fraction)]
                if pace['kind'] == 'typing':
                    self.send('chat-text', text=typed)
                else:
                    self.search(typed)
            elif pace:
                position = pace['from'] + (pace['to'] - pace['from']) * fraction
                self.send('scroll', region=pace['region'], position=position)
            source = self.snapshot()
            src_width, src_height = png_size(source)
            height = max(2, 2 * round(src_height * width / (2 * src_width)))
            if size is not None and size != (width, height):
                raise ValueError('Snapshot aspect ratio changed within a frame sequence')
            size = (width, height)
            with create_output(destination, name) as output:
                subprocess.run(
                    [
                        'ffmpeg',
                        '-nostdin',
                        '-v',
                        'error',
                        '-i',
                        str(source),
                        '-vf',
                        f'scale={width}:{height}',
                        '-frames:v',
                        '1',
                        '-q:v',
                        '2',
                        '-c:v',
                        'mjpeg',
                        '-f',
                        'image2pipe',
                        'pipe:1',
                    ],
                    stdout=output,
                    timeout=20,
                    check=True,
                )
            source.unlink()
        return {
            'name': step['name'],
            'kind': 'frames',
            'files': files,
            'size': size,
            'frameCount': len(files),
            'fps': step['fps'],
            'encoder': 'ffmpeg',
        }


def render(
    scene_file,
    bundle,
    scratch,
    out=None,
    only=None,
    *,
    window_capture=False,
    quiet=False,
    request_screen_recording=False,
    overlays=(),
    mapbox_token_file=None,
):
    if quiet and (window_capture or request_screen_recording):
        raise ValueError('--quiet is for app-view captures, not native window capture')
    scene_file = Path(os.path.abspath(scene_file))
    scene = load_scene(scene_file, only, overlays)
    planned = list(actions(scene, only))
    captures = [item for _, item in planned if item['type'] == 'capture']
    native_capture = next(
        (
            (index, item)
            for index, item in planned
            if item['type'] == 'capture' and item['kind'] in WINDOW_KINDS
        ),
        None,
    )
    if native_capture is not None and not window_capture:
        raise ValueError(
            f'{scene_file} → steps[{native_capture[0]}].kind: native capture requires --window-capture'
        )
    if request_screen_recording and (not window_capture or native_capture is None):
        raise ValueError('--request-screen-recording requires an opted-in native window capture')
    names = [name for step in captures for name in filenames(step)] + ['manifest.json']
    if len(set(names)) != len(names):
        raise ValueError(f'{scene_file} → steps: capture output filenames collide')
    if any(step['kind'] == 'frames' for step in captures) and not shutil.which('ffmpeg'):
        raise ValueError('ffmpeg required for frame sequences')
    scratch = canonical(scratch)
    with exclusive_output(out, names) as output:
        helper = compile_helper(REPO) if native_capture is not None else None
        stop = None
        if helper is not None:
            stop = stop_event()
            check_permission(helper, stop, request=request_screen_recording)
        destination = output
        results = []
        commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()

        def execute(run, replay, done):
            nonlocal destination
            if destination is None:
                screenshots = resources.configure(scratch) / 'screenshots'
                screenshots.mkdir(mode=0o700, exist_ok=True)
                folder = private_directory(screenshots) / ('demo-scene-' + str(uuid.uuid4()))
                folder.mkdir(mode=0o700)
                destination = folder, None
            renderer = SceneRenderer(run, replay, done, helper)
            viewport = scene['viewport']
            try:
                if isinstance(viewport, str):
                    run.command({'type': 'setViewport', 'preset': viewport})
                else:
                    renderer.send('viewport', **viewport)
                if scene.get('timeZone'):
                    renderer.send('presentation', zone=scene['timeZone'], label=scene['modelLabel'])
            except (ValueError, RuntimeError, OSError) as error:
                raise ValueError(f'{scene_file} → presentation setup: {error}') from error
            for index, step in planned:
                try:
                    if step['type'] == 'capture':
                        results.append(renderer.capture(step, destination))
                    else:
                        renderer.apply(step)
                except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
                    raise ValueError(f'{scene_file} → steps[{index}]: {error}') from error
            renderer.check_running()

        open_demo(
            scratch,
            bundle,
            scene['dataset'],
            scene.get('anchor'),
            **({'done': stop} if stop is not None else {}),
            emit=lambda _: None,
            scene=execute,
            present=not quiet,
            **({'overlays': overlays, 'scene_file': scene_file} if scene.get('overlays') else {}),
            **({'mapbox_token': scene['mapboxToken']} if scene.get('mapboxToken') else {}),
            **({'mapbox_token': {'file': mapbox_token_file}} if mapbox_token_file else {}),
        )
        manifest = {
            'schemaVersion': 1,
            'scene': scene_file.name,
            'dataset': scene['dataset'],
            'anchor': scene.get('anchor'),
            'viewport': scene['viewport'],
            'sourceCommit': commit,
            **({'overlays': scene['overlays']} if scene.get('overlays') else {}),
            'captures': results,
        }
        with create_output(destination, 'manifest.json') as file:
            file.write(json.dumps(manifest, indent=2).encode() + b'\n')
        return destination[0] / 'manifest.json'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scene', required=True)
    parser.add_argument('--bundle', required=True)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--out', help='Existing local output directory; never overwrite')
    parser.add_argument('--only', help='Render only this capture, applying its preceding actions')
    parser.add_argument(
        '--quiet', action='store_true', help='Take app-view captures without activation'
    )
    parser.add_argument(
        '--window-capture',
        action='store_true',
        help='Opt in to native window stills and recordings',
    )
    parser.add_argument(
        '--request-screen-recording',
        action='store_true',
        help='Request macOS permission if needed; requires operator approval',
    )
    parser.add_argument(
        '--overlay',
        action='append',
        default=[],
        help='Mock overlay JSON file (repeatable; applied after the scene overlay)',
    )
    parser.add_argument(
        '--mapbox-token-file',
        help='Owner-only file with one Mapbox public token, saved only in the run copy',
    )
    args = parser.parse_args()
    if args.mapbox_token_file:
        args.mapbox_token_file = os.path.abspath(args.mapbox_token_file)
    os.umask(0o077)
    try:
        manifest = render(
            args.scene,
            args.bundle,
            args.scratch,
            args.out,
            args.only,
            window_capture=args.window_capture,
            quiet=args.quiet,
            request_screen_recording=args.request_screen_recording,
            overlays=args.overlay,
            mapbox_token_file=args.mapbox_token_file,
        )
        print(json.dumps({'manifest': str(manifest)}))
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(f'demo:scene refused: {error}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
