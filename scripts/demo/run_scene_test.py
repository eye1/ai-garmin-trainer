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

            def launch(_scratch, _bundle, dataset, anchor, *, emit, scene, present):
                self.assertEqual((dataset, anchor), ('invented', '2026-11-30'))
                self.assertFalse(present)
                run = SimpleNamespace(
                    root=owned, child=SimpleNamespace(poll=lambda: None), command=command
                )
                scene(run, None, threading.Event())

            with (
                patch.object(run_scene, 'load_scene', return_value=scene),
                patch.object(run_scene, 'open_demo', side_effect=launch),
                patch.object(run_scene.subprocess, 'check_output', return_value='a' * 40 + '\n'),
            ):
                manifest = run_scene.render(
                    'authored.json', '/unused-app', scratch, out, 'shot', quiet=True
                )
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

    def test_quiet_refuses_native_capture_before_launch(self):
        with patch.object(run_scene, 'load_scene') as load:
            with self.assertRaisesRegex(ValueError, 'quiet.*not native window capture'):
                run_scene.render(
                    'scene.json', '/unused-app', '/unused', quiet=True, window_capture=True
                )
            load.assert_not_called()

    def test_overlays_reach_the_build_and_are_recorded_in_the_manifest(self):
        record = [{'source': 'scene-inline', 'sha256': 'b' * 64}]
        scene = {
            'dataset': 'invented',
            'viewport': 'wide',
            'overlays': record,
            'steps': [{'type': 'capture', 'kind': 'still', 'name': 'shot'}],
        }
        received = {}

        def launch(_scratch, _bundle, _dataset, _anchor, **kwargs):
            received.update(kwargs)

        with tempfile.TemporaryDirectory() as temp:
            scratch = Path(temp).resolve()
            out = scratch / 'out'
            out.mkdir()
            with (
                patch.object(run_scene, 'load_scene', return_value=scene) as loaded,
                patch.object(run_scene, 'open_demo', side_effect=launch),
                patch.object(run_scene, 'create_output', wraps=run_scene.create_output),
                patch.object(run_scene.subprocess, 'check_output', return_value='a' * 40 + '\n'),
            ):
                manifest = run_scene.render(
                    'scene.json', '/unused-app', scratch, out, overlays=['mock.json']
                )
            self.assertEqual(loaded.call_args.args[2], ['mock.json'])
            self.assertEqual(received['overlays'], ['mock.json'])
            self.assertTrue(str(received['scene_file']).endswith('scene.json'))
            self.assertEqual(json.loads(manifest.read_text())['overlays'], record)


class StepTests(unittest.TestCase):
    """Each new step sends its bridge action, then waits on the matching state check."""

    def renderer(self, ready=True):
        calls = []

        def command(dto):
            calls.append(dto['step'])
            return {'ready': ready}

        run = SimpleNamespace(child=SimpleNamespace(poll=lambda: None), command=command)
        replay = SimpleNamespace(replay=SimpleNamespace(lock=threading.Lock(), log=[]))
        return run_scene.SceneRenderer(run, replay, threading.Event()), calls

    def test_asynchronous_steps_wait_for_their_state_check(self):
        cases = [
            (
                {'type': 'plan-tab', 'tab': 'history'},
                [
                    {'action': 'plan-tab', 'tab': 'history'},
                    {'action': 'plan-state', 'tab': 'history'},
                ],
            ),
            (
                {'type': 'history-week', 'index': 2},
                [
                    {'action': 'history-week', 'index': 2},
                    {'action': 'history-week-state'},
                ],
            ),
            (
                {'type': 'health-period', 'period': 'monthly'},
                [
                    {'action': 'health-period', 'period': 'monthly'},
                    {'action': 'health-period-state', 'period': 'monthly'},
                ],
            ),
            (
                {'type': 'progress-period', 'period': '6m'},
                [
                    {'action': 'progress-period', 'period': '6m'},
                    {'action': 'progress-period-state', 'period': '6m'},
                ],
            ),
            (
                {'type': 'readout', 'chart': 'achievement', 'point': 4},
                [
                    {'action': 'readout', 'chart': 'achievement', 'point': 4},
                    {'action': 'readout-state'},
                ],
            ),
            (
                {'type': 'enlarge', 'widget': 'route'},
                [
                    {'action': 'enlarge', 'widget': 'route'},
                    {'action': 'enlarge-state', 'widget': 'route'},
                ],
            ),
            (
                {'type': 'route-metric', 'metric': 'hr-zone'},
                [
                    {'action': 'route-metric', 'metric': 'hr-zone'},
                    {'action': 'route-metric-state', 'metric': 'hr-zone'},
                ],
            ),
            (
                {'type': 'map-control', 'control': 'satellite'},
                [
                    {'action': 'map-state', 'expect': 'mapbox'},
                    {'action': 'map-control', 'control': 'satellite'},
                    {'action': 'map-state', 'expect': 'mapbox'},
                ],
            ),
            (
                {'type': 'map-control', 'control': 'rotate'},
                [
                    {'action': 'map-state', 'expect': 'mapbox'},
                    {'action': 'map-control', 'control': 'rotate'},
                    {'action': 'map-state', 'expect': 'mapbox'},
                ],
            ),
            (
                {'type': 'map-state', 'expect': 'fallback'},
                [{'action': 'map-state', 'expect': 'fallback'}],
            ),
            (
                {'type': 'activity-search', 'text': 'snow'},
                [
                    {'action': 'activity-search', 'text': 'snow'},
                    {'action': 'activity-search-state'},
                ],
            ),
        ]
        for step, expected in cases:
            renderer, calls = self.renderer()
            renderer.apply(step)
            self.assertEqual(calls, expected, step['type'])

    def test_immediate_steps_send_only_their_action(self):
        for step in (
            {'type': 'cell-mark', 'row': 1, 'column': 2},
            {'type': 'total-mark'},
            {'type': 'readout-clear'},
            {'type': 'enlarge-close'},
        ):
            renderer, calls = self.renderer()
            renderer.apply(step)
            self.assertEqual(
                calls,
                [
                    {
                        'action': step['type'].replace('_', '-'),
                        **{k: v for k, v in step.items() if k != 'type'},
                    }
                ],
            )

    def test_chat_submit_can_stop_at_the_pending_state_then_wait_for_the_answer(self):
        renderer, calls = self.renderer()
        renderer.apply({'type': 'chat-submit', 'until': 'pending'})
        renderer.apply({'type': 'chat-answer'})
        self.assertEqual(
            [call['action'] for call in calls],
            ['chat-submit', 'chat-pending-state', 'chat-state'],
        )
        renderer, calls = self.renderer()
        renderer.apply({'type': 'chat-submit', 'until': 'answer'})
        self.assertEqual([call['action'] for call in calls], ['chat-submit', 'chat-state'])

    def test_activity_uses_the_numeric_id_and_tidies_the_search_field(self):
        renderer, calls = self.renderer()
        renderer.apply({'type': 'activity', 'id': 'resort-day', 'garminId': '14600839259'})
        self.assertEqual(
            calls,
            [
                {'action': 'activity-find', 'id': '14600839259'},
                {'action': 'activity-listed'},
                {'action': 'activity-select'},
                {'action': 'activity-state', 'id': '14600839259'},
                {'action': 'activity-tidy'},
            ],
        )

    def test_search_typing_pace_types_growing_prefixes_into_the_search(self):
        renderer, calls = self.renderer()
        renderer.run.command = lambda dto: (
            calls.append(dto['step']) or {'ready': True, 'capture': str(self.png)}
        )
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            self.png = root / 'screenshots' / 'shot.png'
            self.png.parent.mkdir()
            self.png.write_bytes(
                b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' + struct.pack('>II', 1280, 850)
            )
            renderer.run.root = root
            renderer.search('sn')
        self.assertEqual(
            calls,
            [{'action': 'activity-search', 'text': 'sn'}, {'action': 'activity-search-state'}],
        )

    def test_a_step_that_never_settles_times_out_naming_the_check(self):
        renderer, _ = self.renderer(ready=False)
        renderer.done = SimpleNamespace(is_set=lambda: False, wait=lambda _: None)
        with patch.object(run_scene.time, 'monotonic', side_effect=[0, 0, 100]):
            with self.assertRaisesRegex(TimeoutError, 'plan-state did not settle'):
                renderer.apply({'type': 'plan-tab', 'tab': 'progress'})


if __name__ == '__main__':
    unittest.main()


class MapStateBudgetTest(unittest.TestCase):
    def test_longest_map_wait_stays_within_the_bridge_request_limit(self):
        polls = run_scene.MAP_STATE_DEADLINE_SECONDS / run_scene.MAP_STATE_POLL_SECONDS
        self.assertLessEqual(polls * 2, 4096 // 4)
