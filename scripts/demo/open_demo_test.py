"""demo:open helper contracts without a native launch: build call, settings, handle and refusals."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

DESKTOP = Path(__file__).resolve().parents[1] / 'desktop'
sys.path.insert(0, str(DESKTOP))

import open_demo as demo_open  # noqa: E402


def built(root):
    root = Path(root)
    settings = root / 'settings-v3.json'
    settings.write_text(
        json.dumps(
            {
                'version': 3,
                'keys': {},
                'fields': {
                    'DATABASE_PATH': '/built/app.sqlite',
                    'OLLAMA_BASE_URL': 'http://127.0.0.1:0/v1',
                },
                'chatCatalog': {
                    'version': 1,
                    'defaultEntryId': 'entry_demo_scripted',
                    'entries': [],
                },
            }
        )
    )
    provenance = root / 'provenance.json'
    provenance.write_text(json.dumps({'dataset': 'outbeat-demo', 'chatScript': 'outbeat-demo'}))
    return {
        'database': str(root / 'app.sqlite'),
        'settings': str(settings),
        'provenance': str(provenance),
    }


class OpenTests(unittest.TestCase):
    def test_only_presented_trainer_requests_activation(self):
        for present in (False, True):
            with self.subTest(present=present):
                calls = []
                run = SimpleNamespace(
                    command=calls.append,
                    wait=lambda predicate, label: self.assertTrue(
                        predicate({'view': 'Trainer', 'hydrated': True}), label
                    ),
                )
                demo_open.ready_trainer(run, present=present)
                self.assertEqual(
                    [call['type'] for call in calls],
                    ['presentNaming', 'setViewport'] if present else ['setViewport'],
                )

    def test_overlays_and_scene_pass_through_as_absolute_paths_in_order(self):
        calls = []

        def runner(command, **kwargs):
            calls.append(command)
            return SimpleNamespace(returncode=0, stdout=b'{}', stderr=b'')

        with tempfile.TemporaryDirectory() as temp:
            previous = os.getcwd()
            os.chdir(temp)
            try:
                demo_open.build_dataset(
                    'outbeat-demo',
                    Path('/scratch'),
                    None,
                    runner,
                    overlays=['one.json', '/abs/two.json'],
                    scene_file=Path('/scenes/s.json'),
                )
            finally:
                os.chdir(previous)
            expected = str(Path(temp).resolve() / 'one.json')
        command = calls[0][2:]
        self.assertEqual(command.count('--overlay'), 2)
        self.assertEqual(os.path.realpath(command[command.index('--overlay') + 1]), expected)
        self.assertEqual(command[-4:], ['--overlay', '/abs/two.json', '--scene', '/scenes/s.json'])

    def test_no_overlay_leaves_the_build_command_unchanged(self):
        calls = []

        def runner(command, **kwargs):
            calls.append(command)
            return SimpleNamespace(returncode=0, stdout=b'{}', stderr=b'')

        demo_open.build_dataset('outbeat-demo', Path('/scratch'), None, runner)
        self.assertNotIn('--overlay', calls[0])
        self.assertNotIn('--scene', calls[0])

    def test_build_command_is_closed_and_failures_surface_the_fixture_message(self):
        calls = []

        def runner(command, **kwargs):
            calls.append((command, kwargs))
            return SimpleNamespace(returncode=0, stdout=b'{"database": "x"}', stderr=b'')

        result = demo_open.build_dataset('outbeat-demo', Path('/scratch'), '2026-11-30', runner)
        self.assertEqual(result, {'database': 'x'})
        command = calls[0][0]
        self.assertTrue(command[0].endswith('node_modules/.bin/tsx'))
        self.assertEqual(
            command[2:],
            ['--dataset', 'outbeat-demo', '--scratch', '/scratch', '--anchor', '2026-11-30'],
        )
        self.assertNotIn('shell', calls[0][1])

        def refusing(command, **kwargs):
            return SimpleNamespace(
                returncode=1,
                stdout=b'',
                stderr=b'demo-fixtures/datasets/x/profile.json \xe2\x86\x92 goals: bad',
            )

        with self.assertRaises(ValueError) as caught:
            demo_open.build_dataset('x', Path('/scratch'), runner=refusing)
        self.assertIn('profile.json', str(caught.exception))

    def test_settings_stay_keyless_and_retarget_only_the_run_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            output = built(folder)
            run = SimpleNamespace(database=Path(folder) / 'run' / 'trainer.sqlite')
            settings = demo_open.demo_settings(output, run, 'http://127.0.0.1:5555/v1')
            self.assertEqual(settings['fields']['DATABASE_PATH'], str(run.database))
            self.assertEqual(settings['fields']['OLLAMA_BASE_URL'], 'http://127.0.0.1:5555/v1')
            self.assertEqual(settings['keys'], {})
            self.assertEqual(
                json.loads(Path(output['settings']).read_text())['fields']['DATABASE_PATH'],
                '/built/app.sqlite',
            )
            leaked = json.loads(Path(output['settings']).read_text())
            leaked['keys'] = {'OPENAI_API_KEY': 'sk-x'}
            Path(output['settings']).write_text(json.dumps(leaked))
            with self.assertRaises(ValueError):
                demo_open.demo_settings(output, run, 'http://127.0.0.1:5555/v1')

    def test_only_the_fixed_synthetic_invalid_mapbox_token_can_be_added(self):
        with tempfile.TemporaryDirectory() as folder:
            output = built(folder)
            run = SimpleNamespace(database=Path(folder) / 'run' / 'trainer.sqlite')
            settings = demo_open.demo_settings(
                output, run, 'http://127.0.0.1:5555/v1', 'synthetic-invalid'
            )
            self.assertEqual(
                settings['keys'],
                {'MAPBOX_ACCESS_TOKEN': demo_open.SYNTHETIC_INVALID_MAPBOX_TOKEN},
            )
            self.assertTrue(demo_open.SYNTHETIC_INVALID_MAPBOX_TOKEN.startswith('pk.'))
            for other in ('pk.real-looking-token', 'sk.secret', ''):
                with self.assertRaises(ValueError):
                    demo_open.demo_settings(output, run, 'http://127.0.0.1:5555/v1', other)

    def test_a_token_file_supplies_one_owner_only_public_token(self):
        with tempfile.TemporaryDirectory() as folder:
            output = built(folder)
            run = SimpleNamespace(database=Path(folder) / 'run' / 'trainer.sqlite')
            token = Path(folder) / 'token.js'
            value = 'pk.' + 'a' * 40 + '.' + 'b' * 20
            token.write_text(f'window.MAPBOX_TOKEN="{value}";')
            token.chmod(0o600)
            settings = demo_open.demo_settings(
                output, run, 'http://127.0.0.1:5555/v1', {'file': str(token)}
            )
            self.assertEqual(settings['keys'], {'MAPBOX_ACCESS_TOKEN': value})
            token.chmod(0o644)
            with self.assertRaises(ValueError):
                demo_open.demo_settings(output, run, 'http://x/v1', {'file': str(token)})
            token.chmod(0o600)
            token.write_text(f'"{value}" "pk.{"c" * 40}"')
            with self.assertRaises(ValueError):
                demo_open.demo_settings(output, run, 'http://x/v1', {'file': str(token)})
            with self.assertRaises(ValueError):
                demo_open.demo_settings(output, run, 'http://x/v1', {'file': 'relative.js'})

    def test_install_settings_requires_a_stopped_exclusive_run_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'config').mkdir()
            (root / 'config/settings-v2.json').write_text('{"version":2}')
            run = SimpleNamespace(child=None, root=root, database=root / 'trainer.sqlite')
            run.database.write_text('')
            demo_open.install_settings(run, {'version': 3, 'keys': {}})
            self.assertEqual(
                json.loads((root / 'config/settings-v3.json').read_text())['version'], 3
            )
            self.assertEqual((root / 'config/settings-v3.json').stat().st_mode & 0o777, 0o600)
            self.assertTrue((root / 'prepared-keyless-settings.json').exists())
            live = SimpleNamespace(child=object(), root=root, database=root / 'trainer.sqlite')
            with self.assertRaises(ValueError):
                demo_open.install_settings(live, {})
            foreign = SimpleNamespace(child=None, root=root, database=Path('/elsewhere/t.sqlite'))
            with self.assertRaises(ValueError):
                demo_open.install_settings(foreign, {})

    def test_handle_is_private_and_carries_the_bridge_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            output = built(folder)
            root = Path(folder) / 'run'
            root.mkdir()
            run = SimpleNamespace(
                id='run-1',
                boot='boot-1',
                root=root,
                origin='http://127.0.0.1:4000',
                config={'port': 4001, 'token': 'capability-token'},
            )
            handle = demo_open.write_handle(run, output)
            self.assertEqual(handle.stat().st_mode & 0o777, 0o600)
            value = json.loads(handle.read_text())
            self.assertEqual(value['runId'], 'run-1')
            self.assertEqual(value['controlPort'], 4001)
            self.assertEqual(value['dataset'], 'outbeat-demo')
            self.assertEqual(value['screenshots'], str(root / 'screenshots'))

    def test_script_path_is_the_resolved_copy_in_the_build_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            output = built(folder)
            output['script'] = str(Path(folder) / 'chat-script.json')
            with self.assertRaises(ValueError):
                demo_open.script_path(output)
            Path(output['script']).write_text('{}')
            self.assertEqual(demo_open.script_path(output), Path(output['script']))

    def test_stop_event_sets_on_sigterm(self):
        previous = demo_open.signal.getsignal(demo_open.signal.SIGTERM)
        try:
            done = demo_open.stop_event()
            self.assertFalse(done.is_set())
            os.kill(os.getpid(), demo_open.signal.SIGTERM)
            self.assertTrue(done.wait(2))
        finally:
            demo_open.signal.signal(demo_open.signal.SIGTERM, previous)
            demo_open.signal.signal(demo_open.signal.SIGINT, demo_open.signal.default_int_handler)

    def test_cli_refuses_a_missing_bundle_before_any_launch(self):
        result = subprocess.run(
            [
                sys.executable,
                str(Path(demo_open.__file__)),
                '--dataset',
                'outbeat-demo',
                '--bundle',
                '/nonexistent/Outbeat.app',
                '--scratch',
                '/nonexistent',
            ],
            capture_output=True,
            timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b'"open": true', result.stdout)


if __name__ == '__main__':
    unittest.main()
