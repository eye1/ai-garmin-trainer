"""Window opt-in and authenticated child binding, without touching OS permissions."""

import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import run_scene  # Installs the desktop import path through open_demo.
import window_capture


class WindowCaptureTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.scratch = Path(temp.name).resolve()
        self.done = threading.Event()
        self.step = {'type': 'capture', 'kind': 'window-still', 'name': 'owned'}
        self.scene = {'dataset': 'invented', 'viewport': 'wide', 'steps': [self.step]}

    def test_native_step_does_not_compile_or_prompt_without_opt_in(self):
        with (
            patch.object(run_scene, 'load_scene', return_value=self.scene),
            patch.object(run_scene, 'compile_helper') as compiler,
            patch.object(run_scene, 'check_permission') as permission,
            patch.object(run_scene, 'open_demo') as launch,
        ):
            with self.assertRaisesRegex(ValueError, r'steps\[0\]\.kind.*--window-capture'):
                run_scene.render('owned.json', '/unused-app', self.scratch)
            compiler.assert_not_called()
            permission.assert_not_called()
            launch.assert_not_called()

    def test_refused_permission_never_launches_the_demo(self):
        with (
            patch.object(run_scene, 'load_scene', return_value=self.scene),
            patch.object(run_scene, 'compile_helper', return_value='helper'),
            patch.object(run_scene, 'stop_event', return_value=self.done),
            patch.object(run_scene, 'open_demo') as launch,
            patch.object(
                window_capture, 'invoke', side_effect=ValueError('no permission')
            ) as invoke,
        ):
            with self.assertRaisesRegex(ValueError, 'no permission'):
                run_scene.render('owned.json', '/unused-app', self.scratch, window_capture=True)
            invoke.assert_called_once_with('helper', ['preflight'], self.done, 8)
            launch.assert_not_called()

    def test_permission_request_has_an_explicit_flag(self):
        with patch.object(window_capture, 'invoke') as call:
            window_capture.check_permission('helper', self.done, request=True)
            call.assert_called_once_with('helper', ['preflight', '--request'], self.done, 40)

    def test_capture_requires_current_authenticated_owned_pid_and_boot(self):
        child = SimpleNamespace(pid=42, poll=Mock(return_value=None))
        bundle = self.scratch / 'Outbeat.app'
        binary = bundle / 'Contents/MacOS/garmin-trainer-desktop'
        out = self.scratch / 'shot.png'
        identity = {'pid': 42, 'runId': 'owned-run', 'boot': 'current-boot'}
        run = SimpleNamespace(
            child=child,
            bundle=bundle,
            binary=binary,
            id='owned-run',
            boot='current-boot',
            descriptor={'demoReplayPort': 4444},
            http=Mock(return_value=identity),
        )
        with patch.object(window_capture, 'invoke') as invoke:
            for field, foreign in [('pid', 100), ('boot', 'old-boot'), ('runId', 'other')]:
                run.http.return_value = {**identity, field: foreign}
                with self.assertRaisesRegex(ValueError, 'authenticated demo process'):
                    window_capture.capture_window('helper', run, self.done, self.step, out)
            invoke.assert_not_called()
            run.http.return_value = identity
            invoke.return_value = {'width': 1200, 'height': 850}
            out.write_bytes(b'fake owned media')
            result = window_capture.capture_window('helper', run, self.done, self.step, out)
            self.assertEqual(result, {'width': 1200, 'height': 850})
            invoke.assert_called_once_with(
                'helper', ['window-still', '42', str(binary), str(out), '0'], self.done, 25
            )
            # Never publish after the child exits, even if a helper reported success.
            child.poll.side_effect = [None, 0]
            with self.assertRaisesRegex(RuntimeError, 'ended before capture publication'):
                window_capture.capture_window('helper', run, self.done, self.step, out)
