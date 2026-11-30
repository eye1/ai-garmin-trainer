"""Scene execution, exclusive output and manifests without a native launch."""

import json
from pathlib import Path
import struct
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import run_scene


class SceneTests(unittest.TestCase):
    def test_rounding_counts_and_padding(self):
        def frames(duration, fps):
            return {'kind': 'frames', 'name': 'clip', 'durationMs': duration, 'fps': fps}

        self.assertEqual(run_scene.frame_count(frames(2500, 1)), 3)
        self.assertEqual(
            run_scene.filenames(frames(125, 24)), ['clip-000.jpg', 'clip-001.jpg', 'clip-002.jpg']
        )
        files = run_scene.filenames(frames(50_000, 20))
        self.assertEqual(
            (len(files), files[0], files[-1]), (1000, 'clip-0000.jpg', 'clip-0999.jpg')
        )

    def test_output_conflict_refuses_before_launch_even_for_a_dangling_symlink(self):
        scene = {
            'dataset': 'fake',
            'viewport': 'wide',
            'steps': [
                {'type': 'capture', 'kind': 'still', 'name': 'shot'},
            ],
        }
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(run_scene, 'load_scene', return_value=scene),
            patch.object(run_scene, 'open_demo') as launch,
        ):
            scratch = Path(temp).resolve()
            (scratch / 'shot.png').symlink_to(scratch / 'missing')
            with self.assertRaisesRegex(ValueError, 'out conflict.*shot.png'):
                run_scene.render('scene.json', '/missing.app', scratch, scratch)
            launch.assert_not_called()
            self.assertTrue((scratch / 'shot.png').is_symlink())

    def test_explicit_empty_output_does_not_use_the_checkout(self):
        with run_scene.exclusive_output(None, []) as default:
            self.assertIsNone(default)
        with self.assertRaisesRegex(ValueError, 'out requires'):
            with run_scene.exclusive_output('', []):
                self.fail('empty output path was accepted')

    def test_late_conflict_does_not_overwrite(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp).resolve()
            with run_scene.exclusive_output(out, ['shot.png']) as destination:
                (out / 'shot.png').write_text('external writer')
                with self.assertRaises(FileExistsError):
                    run_scene.create_output(destination, 'shot.png')
            self.assertEqual((out / 'shot.png').read_text(), 'external writer')

    def test_only_retains_action_order_and_uses_owned_snapshot_in_exclusive_output(self):
        source = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' + struct.pack('>II', 1280, 850)
        scene = {
            'dataset': 'invented',
            'anchor': '2026-11-30',
            'viewport': 'wide',
            'steps': [
                {'type': 'capture', 'name': 'omitted', 'kind': 'still'},
                {'type': 'chat-text', 'text': 'Scripted demo'},
                {'type': 'capture', 'name': 'shot', 'kind': 'still'},
                {'type': 'chat-submit'},
            ],
        }
        calls = []
        with tempfile.TemporaryDirectory() as temp:
            scratch = Path(temp).resolve()
            owned = scratch / 'run'
            screenshots = owned / 'screenshots'
            screenshots.mkdir(parents=True)
            snapshot = screenshots / 'capture-fixture.png'
            snapshot.write_bytes(source)
            out = scratch / 'out'
            out.mkdir()

            def command(dto):
                calls.append(dto)
                return {'capture': str(snapshot)}

            def launch(_scratch, _bundle, dataset, anchor, *, emit, scene):
                self.assertEqual((dataset, anchor), ('invented', '2026-11-30'))
                run = SimpleNamespace(
                    root=owned, child=SimpleNamespace(poll=lambda: None), command=command
                )
                scene(run, None, threading.Event())

            with (
                patch.object(run_scene, 'load_scene', return_value=scene),
                patch.object(run_scene, 'open_demo', side_effect=launch),
                patch.object(run_scene.subprocess, 'check_output', return_value='a' * 40 + '\n'),
            ):
                manifest = run_scene.render('authored.json', '/unused-app', scratch, out, 'shot')
            self.assertEqual(
                calls,
                [
                    {'type': 'setViewport', 'preset': 'wide'},
                    {'type': 'demo', 'step': {'action': 'chat-text', 'text': 'Scripted demo'}},
                    {'type': 'demo', 'step': {'action': 'snapshot'}},
                ],
            )
            self.assertFalse(snapshot.exists())
            self.assertEqual({path.name for path in out.iterdir()}, {'shot.png', 'manifest.json'})
            self.assertEqual((out / 'shot.png').read_bytes(), source)
            self.assertEqual(
                json.loads(manifest.read_text()),
                {
                    'schemaVersion': 1,
                    'scene': 'authored.json',
                    'dataset': 'invented',
                    'anchor': '2026-11-30',
                    'viewport': 'wide',
                    'sourceCommit': 'a' * 40,
                    'captures': [
                        {
                            'name': 'shot',
                            'kind': 'still',
                            'size': [1280, 850],
                            'files': ['shot.png'],
                        }
                    ],
                },
            )
