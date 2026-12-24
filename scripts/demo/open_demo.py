#!/usr/bin/env python3
"""Open the real ordinary Outbeat app on a demo dataset and keep it open until stopped.

Developer-only. The window is presented on screen (the explicit `presentNaming`
route of the owned run), unlike quiet smoke. Everything runs through the existing
ordinary admission and isolation: an owned copy of the bundle, an owned online
copy of the demo database, an owned config root and a keyless settings file that
points chat at the loopback replay of the dataset's chat script. The operator's
normal app, database, settings and keys are never read, targeted or changed.
Stop with Ctrl-C or SIGTERM; only what this command created is disposed of.
"""

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

DESKTOP = Path(__file__).resolve().parents[1] / 'desktop'
sys.path.insert(0, str(DESKTOP))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import smoke_resources as resources  # noqa: E402
from chat_replay import ReplayServer, load_script  # noqa: E402
from native_smoke import REPO, canonical, private_json, source_identity  # noqa: E402
from ordinary_identity import ordinary_preparation  # noqa: E402
from ordinary_smoke import OrdinaryRun, private_directory  # noqa: E402

HANDLE_NAME = 'demo-handle.json'
SYNTHETIC_INVALID_MAPBOX_TOKEN = 'pk.synthetic-invalid-outbeat-demo-token'
MAPBOX_PUBLIC_TOKEN = re.compile(r'pk\.[A-Za-z0-9._-]{20,4000}')


def mapbox_token_from_file(path):
    """The single Mapbox public token in an owner-private file; the value is never printed."""
    file = Path(path)
    if not file.is_absolute() or file.is_symlink() or not file.is_file():
        raise ValueError('--mapbox-token-file must be an absolute regular file')
    if file.stat().st_mode & 0o077:
        raise ValueError('--mapbox-token-file must be readable only by its owner')
    tokens = set(MAPBOX_PUBLIC_TOKEN.findall(file.read_text(encoding='utf-8')))
    if len(tokens) != 1:
        raise ValueError('--mapbox-token-file must contain exactly one Mapbox public token')
    return tokens.pop()


BUILD_TIMEOUT_SECONDS = 120


def absolute_overlays(overlays):
    """Overlay files as absolute paths in the caller's directory (the builds run in the repo)."""
    return [os.path.abspath(path) for path in overlays or ()]


def build_dataset(
    dataset, scratch, anchor=None, runner=subprocess.run, overlays=(), scene_file=None
):
    """Runs `demo:build` and returns its JSON result; a refusal is shown, not hidden."""
    command = [
        str(REPO / 'node_modules/.bin/tsx'),
        str(REPO / 'scripts/demo/build.ts'),
        '--dataset',
        dataset,
        '--scratch',
        str(scratch),
    ]
    if anchor:
        command += ['--anchor', anchor]
    for overlay in absolute_overlays(overlays):
        command += ['--overlay', overlay]
    if scene_file:
        command += ['--scene', str(scene_file)]
    result = runner(command, cwd=REPO, capture_output=True, timeout=BUILD_TIMEOUT_SECONDS)
    if result.returncode:
        raise ValueError(
            result.stderr.decode(errors='replace').strip()[-1500:] or 'demo:build refused'
        )
    return json.loads(result.stdout)


def script_path(built):
    """The build's private copy of the chat script, with activity references resolved."""
    path = Path(built['script'])
    if not path.is_file() or path.is_symlink():
        raise ValueError('The built chat script is missing from the demo build folder')
    return path


def demo_settings(built, run, replay_base_url, mapbox_token=None):
    """The built keyless settings, retargeted at this run's database and replay endpoint.

    `mapbox_token='synthetic-invalid'` adds only the fixed fictional Mapbox token that
    Mapbox refuses, to show the fallback; no other token can be installed."""
    settings = json.loads(Path(built['settings']).read_text())
    if settings.get('keys'):
        raise ValueError('Demo settings must be keyless')
    if mapbox_token not in (None, 'synthetic-invalid') and not (
        isinstance(mapbox_token, dict) and set(mapbox_token) == {'file'}
    ):
        raise ValueError('Only the synthetic invalid Mapbox token or a token file is supported')
    settings['fields']['DATABASE_PATH'] = str(run.database)
    settings['fields']['OLLAMA_BASE_URL'] = replay_base_url
    if mapbox_token == 'synthetic-invalid':
        settings['keys'] = {'MAPBOX_ACCESS_TOKEN': SYNTHETIC_INVALID_MAPBOX_TOKEN}
    elif mapbox_token:
        settings['keys'] = {'MAPBOX_ACCESS_TOKEN': mapbox_token_from_file(mapbox_token['file'])}
    return settings


def install_settings(run, settings):
    """Only this exclusive run's config root; the built settings are never edited."""
    if run.child is not None or run.database.parent != run.root or run.database.is_symlink():
        raise ValueError('Stopped exclusive run copy required')
    (run.root / 'config/settings-v2.json').rename(run.root / 'prepared-keyless-settings.json')
    private_json(run.root / 'config/settings-v3.json', settings)


def write_handle(run, built):
    """Private handle for the dev bridge (task B). The capability stays in this 0600 file."""
    handle = run.root / HANDLE_NAME
    private_json(
        handle,
        {
            'runId': run.id,
            'boot': run.boot,
            'controlPort': run.config['port'],
            'capability': run.config['token'],
            'origin': run.origin,
            'root': str(run.root),
            'screenshots': str(run.root / 'screenshots'),
            'dataset': json.loads(Path(built['provenance']).read_text())['dataset'],
        },
    )
    return handle


def ready_trainer(run, *, present):
    """Wait for the owned Trainer; only presented demos request activation."""
    if present:
        run.command({'type': 'presentNaming'})
    run.command({'type': 'setViewport', 'preset': 'wide'})
    run.wait(lambda value: value['view'] == 'Trainer' and value['hydrated'], 'Hydrated Trainer')


def stop_event():
    done = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: done.set())
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    return done


@resources.invocation
def open_demo(
    scratch,
    bundle,
    dataset,
    anchor=None,
    done=None,
    emit=None,
    *,
    scene=None,
    present=True,
    overlays=(),
    scene_file=None,
    mapbox_token=None,
    replay_sleep=time.sleep,
):
    done = done or stop_event()
    emit = emit or (lambda line: print(line, flush=True))
    scratch = private_directory(resources.configure(canonical(scratch)))
    bundle = canonical(bundle)
    built = build_dataset(dataset, scratch, anchor, overlays=overlays, scene_file=scene_file)
    replay = ReplayServer(load_script(script_path(built)), sleep=replay_sleep).start()
    run = None
    try:
        source = source_identity()
        with ordinary_preparation(REPO, bundle, source, scratch) as (verified, inventory):
            try:
                run = OrdinaryRun(
                    scratch,
                    Path(built['database']),
                    source,
                    bundle,
                    inventory,
                    verified=verified,
                    demo_replay_port=urlsplit(replay.base_url).port,
                )
                install_settings(run, demo_settings(built, run, replay.base_url, mapbox_token))
                run.start(run.binary)
                ready_trainer(run, present=present)
                handle = write_handle(run, built)
                emit(
                    json.dumps(
                        {
                            'open': True,
                            'dataset': dataset,
                            'handle': str(handle),
                            'run': str(run.root),
                            'replay': replay.base_url,
                            'stop': 'Ctrl-C or SIGTERM disposes only what this command created',
                        }
                    )
                )
                if scene is not None:
                    scene(run, replay, done)
                else:
                    while not done.wait(0.5):
                        if run.child.poll() is not None:
                            raise RuntimeError('The demo app exited; nothing else was touched')
            finally:
                if run is not None:
                    with resources.preserve_failure():
                        run.stop()
    finally:
        with resources.preserve_failure():
            replay.stop()
    emit(json.dumps({'closed': True, 'replayServed': replay.replay.log[-20:]}))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dataset', required=True)
    parser.add_argument(
        '--bundle', required=True, help='Actual unmodified desktop:build Outbeat.app'
    )
    parser.add_argument('--scratch', required=True, help='Canonical allocator-returned task root')
    parser.add_argument(
        '--anchor', help='Relative datasets: the date offset 0 refers to (YYYY-MM-DD)'
    )
    parser.add_argument(
        '--overlay',
        action='append',
        default=[],
        help='Mock overlay JSON file (repeatable; applied in order)',
    )
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        open_demo(args.scratch, args.bundle, args.dataset, args.anchor, overlays=args.overlay)
    except ValueError as error:
        print('demo:open refused: %s' % error, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
