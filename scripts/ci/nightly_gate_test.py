import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, MagicMock

from nightly_gate import (
    GATE_JOB,
    NATIVE_JOB,
    api,
    collection,
    decide,
    decide_windows,
    is_windows_path,
    main,
)

A = 'a' * 40
B = 'b' * 40


def run(sha=A, **kwargs):
    return dict(
        id=1, head_sha=sha, head_branch='main', event='schedule', status='completed', **kwargs
    )


def jobs(result='success', allocated=True, gate='success'):
    return [
        dict(name=GATE_JOB, status='completed', conclusion=gate),
        dict(
            name=NATIVE_JOB,
            status='completed',
            conclusion=result,
            runner_id=1 if allocated else 0,
            started_at='2026-10-31T02:17:00Z' if allocated else None,
        ),
    ]


class GateTests(unittest.TestCase):
    def test_initial_changed_and_every_allocated_outcome(self):
        self.assertTrue(decide([], lambda _: [], A, 2)[0])
        for result in [
            'success',
            'failure',
            'cancelled',
            'timed_out',
            'action_required',
            'startup_failure',
            'neutral',
        ]:
            self.assertFalse(decide([run()], lambda _: jobs(result), A, 2)[0], result)
            self.assertTrue(decide([run()], lambda _: jobs(result), B, 2)[0], result)

    def test_carried_skip_and_preallocation_failure(self):
        self.assertFalse(decide([run()], lambda _: jobs('skipped', False), A, 2)[0])
        for result in ['cancelled', 'startup_failure']:
            self.assertTrue(decide([run()], lambda _: jobs(result, False), A, 2)[0])
        for gate in ['failure', 'cancelled', 'timed_out']:
            self.assertTrue(decide([run()], lambda _: jobs('skipped', False, gate), A, 2)[0])
            self.assertTrue(decide([run()], lambda _: jobs(gate=gate)[:1], A, 2)[0])

    def test_current_incomplete_and_newest_baseline(self):
        current = {**run(), 'id': 3}
        incomplete = {**run(), 'id': 2, 'status': 'in_progress'}
        self.assertFalse(decide([run(), current, incomplete], lambda _: jobs(), A, 3)[0])
        newest = {**run(B), 'id': 2}
        self.assertTrue(decide([run(), newest], lambda _: jobs(), A, 3)[0])

    def test_uncertain_metadata_fails_closed(self):
        for source in ['a' * 39, 'z' * 40, 'A' * 40, None]:
            with self.assertRaises(ValueError):
                decide([], lambda _: [], source, 2)
        bad_runs = [
            None,
            [None],
            [run(), run()],
            [{**run(), 'head_sha': 'bad'}],
            [{**run(), 'head_branch': 'feature'}],
            [{**run(), 'event': 'push'}],
        ]
        for history in bad_runs:
            with self.assertRaises(ValueError):
                decide(history, lambda _: jobs(), A, 2)
        for bad in [
            None,
            [],
            jobs() + jobs(),
            jobs() + [dict(name='unknown')],
            [{**jobs()[0], 'status': 'in_progress'}, jobs()[1]],
            [jobs()[0], {**jobs()[1], 'status': 'queued'}],
            [jobs()[0], {**jobs()[1], 'conclusion': 'unknown'}],
            jobs(allocated=False),
            jobs(gate='failure'),
        ]:
            with self.assertRaises(ValueError):
                decide([run()], lambda _: bad, A, 2)
        with self.assertRaises(ValueError):
            decide([], lambda _: [], A, 2, truncated=True)
        with self.assertRaises(ValueError):
            collection({'total_count': 0, 'jobs': [1]}, 'jobs')
        with self.assertRaises(ValueError):
            collection({'jobs': []}, 'jobs')

    def test_environment_outputs_and_exact_source(self):
        with tempfile.TemporaryDirectory() as directory:
            output, summary = Path(directory) / 'output', Path(directory) / 'summary'
            env = dict(
                GITHUB_REF='refs/heads/main',
                GITHUB_EVENT_NAME='workflow_dispatch',
                GITHUB_SHA=A,
                GITHUB_RUN_ID='2',
                GITHUB_OUTPUT=str(output),
                GITHUB_STEP_SUMMARY=str(summary),
            )
            with (
                patch.dict(os.environ, env),
                patch('nightly_gate.api', return_value={'total_count': 0, 'workflow_runs': []}),
            ):
                self.assertEqual(main(), 0)
                self.assertIn(f'source_sha={A}', output.read_text())
                self.assertIn('should_run=true', output.read_text())
            for key, value in [('GITHUB_REF', 'refs/heads/feature'), ('GITHUB_EVENT_NAME', 'push')]:
                with (
                    patch.dict(os.environ, {**env, key: value}),
                    patch('nightly_gate.api') as request,
                ):
                    self.assertEqual(main(), 1)
                    request.assert_not_called()
            with (
                patch.dict(os.environ, env),
                patch('nightly_gate.api', side_effect=OSError('private response')),
            ):
                self.assertEqual(main(), 1)
                self.assertNotIn('private response', summary.read_text())

    def test_api_time_size_and_collection_limits(self):
        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps({'jobs': []}).encode()
        with (
            patch.dict(os.environ, {'GITHUB_REPOSITORY': 'owner/repo', 'GH_TOKEN': 'unit-secret'}),
            patch('nightly_gate.urlopen', return_value=response) as request,
        ):
            api('runs/1/jobs')
            self.assertEqual(request.call_args.kwargs['timeout'], 10)
            response.read.assert_called_with(1024 * 1024 + 1)
            response.read.return_value = b'x' * (1024 * 1024 + 1)
            with self.assertRaises(ValueError):
                api('runs/1/jobs')
        rows, truncated = collection({'jobs': [], 'total_count': 21}, 'jobs')
        self.assertEqual(rows, [])
        self.assertTrue(truncated)


def windows_run(run_id=1, sha=A, result='success'):
    return {**run(sha, conclusion=result), 'id': run_id}


def windows_jobs(result='success', runner=7):
    return [
        dict(id=11, name=GATE_JOB, status='completed', conclusion='success', run_attempt=1),
        dict(
            id=12,
            name='tests / Resources and native',
            status='completed',
            conclusion=result,
            runner_id=runner,
            started_at='2026-12-01T04:41:00Z' if runner else None,
            run_attempt=1,
        ),
    ]


def comparison(*files, **fields):
    return {
        'files': list(files),
        'commits': [{}],
        'total_commits': 1,
        'status': 'ahead',
        'merge_base_commit': {'sha': A},
        **fields,
    }


class WindowsGateTests(unittest.TestCase):
    def test_uses_the_most_recent_allocated_run_even_when_it_failed(self):
        skip = windows_jobs('skipped', None)[:1] + [
            dict(
                id=13,
                name='tests',
                status='completed',
                conclusion='skipped',
                run_attempt=1,
            )
        ]
        load_jobs = MagicMock(side_effect={1: windows_jobs('failure'), 2: skip}.__getitem__)
        compare = MagicMock()
        allocate, reason = decide_windows(
            [
                windows_run(2, B),
                windows_run(1, A, 'failure'),
                windows_run(3),
                windows_run(4),
            ],
            load_jobs,
            compare,
            A,
            3,
        )
        self.assertFalse(allocate)
        self.assertIn('run 1 (failure)', reason)
        self.assertIn('0 unmatched', reason)
        compare.assert_not_called()

    def test_allocation_in_any_attempt_counts_but_not_queued_work(self):
        first_gate, rerun_worker = windows_jobs('cancelled')
        rerun_worker['run_attempt'] = 2
        self.assertFalse(
            decide_windows(
                [windows_run(result='cancelled')],
                lambda _: [first_gate, rerun_worker],
                MagicMock(),
                A,
                2,
            )[0]
        )
        for result, runner in [('cancelled', 0), ('startup_failure', None), ('skipped', None)]:
            with self.subTest(result=result):
                self.assertTrue(
                    decide_windows(
                        [windows_run()], lambda _: windows_jobs(result, runner), MagicMock(), A, 2
                    )[0]
                )
        for truncated in [False, True]:
            self.assertTrue(decide_windows([], lambda _: [], MagicMock(), A, 2, truncated)[0])

    def test_compares_from_allocated_sha_and_counts_both_rename_paths_and_deletions(self):
        for files, allocate in [
            ([dict(filename='docs/windows.md', status='modified')], False),
            (
                [
                    dict(
                        filename='docs/moved.txt',
                        previous_filename='src-tauri/old.rs',
                        status='renamed',
                    )
                ],
                True,
            ),
            ([dict(filename='scripts/desktop/deleted.py', status='removed')], True),
            (
                [dict(filename='docs/new.md', previous_filename='docs/old.md', status='renamed')],
                False,
            ),
            ([], False),
        ]:
            with self.subTest(files=files):
                compare = MagicMock(return_value=(comparison(*files), False))
                self.assertEqual(
                    decide_windows([windows_run()], lambda _: windows_jobs(), compare, B, 2)[0],
                    allocate,
                )
                compare.assert_called_once_with(A, B)
        _, reason = decide_windows(
            [windows_run()],
            lambda _: windows_jobs(),
            lambda *_: (
                comparison(
                    dict(filename='docs/new.md', previous_filename='docs/old.md', status='renamed')
                ),
                False,
            ),
            B,
            2,
        )
        self.assertIn('2 unmatched', reason)

    def test_conservative_comparison_fallbacks(self):
        cases = [
            (comparison(*(dict(filename=f'docs/{i}') for i in range(300))), False),
            (comparison(), True),
            (comparison(total_commits=251), False),
            (comparison(status='behind'), False),
            (comparison(status='diverged', merge_base_commit={'sha': B}), False),
        ]
        for value in cases:
            self.assertTrue(
                decide_windows([windows_run()], lambda _: windows_jobs(), lambda *_: value, B, 2)[0]
            )

    def test_fail_closed_on_malformed_windows_metadata(self):
        for value in [
            {},
            comparison(dict(filename=None)),
            comparison(dict(filename='foo', status='renamed')),
        ]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                decide_windows(
                    [windows_run()], lambda _: windows_jobs(), lambda *_: (value, False), B, 2
                )
        for invalid in [
            [],
            windows_jobs()[:1],
            windows_jobs(runner=None),
            windows_jobs(runner='7'),
        ]:
            with self.subTest(jobs=invalid), self.assertRaises(ValueError):
                decide_windows([windows_run()], lambda _: invalid, MagicMock(), B, 2)

    def test_path_set_members_and_unmatched_docs(self):
        for path in [
            'src-tauri/src/module.rs',
            'scripts/desktop/assemble.mjs',
            'scripts/ci/nightly_gate.py',
            '.github/workflows/windows-tests.yml',
            '.github/workflows/nightly-windows.yml',
            'package.json',
            'package-lock.json',
            'tsconfig.build.json',
            'next.config.ts',
            'vitest.config.ts',
            'src/lib/db/local-path.ts',
            'src/lib/env.ts',
            'tests/native-smoke-dom.test.tsx',
            'tests/desktop-configuration-fixture.ts',
            'tests/test-timeouts.ts',
        ]:
            self.assertTrue(is_windows_path(path), path)
        for path in [
            'README.md',
            'src-tauri-old/src/main.rs',
            'src/lib/unrelated.ts',
            'tests/notes.md',
        ]:
            self.assertFalse(is_windows_path(path), path)

    def test_windows_dispatch_routes_history_and_compare_and_never_allocates_on_error(self):
        with tempfile.TemporaryDirectory() as directory:
            output, summary = Path(directory) / 'output', Path(directory) / 'summary'
            env = dict(
                GITHUB_REF='refs/heads/main',
                GITHUB_EVENT_NAME='workflow_dispatch',
                GITHUB_SHA=B,
                GITHUB_RUN_ID='2',
                GITHUB_OUTPUT=str(output),
                GITHUB_STEP_SUMMARY=str(summary),
            )
            with (
                patch.dict(os.environ, env),
                patch(
                    'nightly_gate.api',
                    side_effect=[
                        {'total_count': 1, 'workflow_runs': [windows_run(result='failure')]},
                        {'total_count': 2, 'jobs': windows_jobs('failure')},
                    ],
                ) as history,
            ):
                with patch(
                    'nightly_gate.request_json', return_value=(comparison(), False)
                ) as compare:
                    self.assertEqual(main('windows'), 0)
                    compare.assert_called_once_with(f'compare/{A}...{B}')
                self.assertIn('nightly-windows.yml/runs?', history.call_args_list[0].args[0])
                self.assertIn('filter=all', history.call_args_list[1].args[0])
                self.assertIn(f'should_run=false\nsource_sha={B}', output.read_text())
                self.assertIn('A skip is not a pass.', summary.read_text())
            output.unlink()
            with (
                patch.dict(os.environ, env),
                patch(
                    'nightly_gate.api',
                    side_effect=[
                        {'total_count': 1, 'workflow_runs': [windows_run()]},
                        {'total_count': 2, 'jobs': windows_jobs()},
                    ],
                ),
                patch('nightly_gate.request_json', side_effect=OSError('private denied response')),
            ):
                self.assertEqual(main('windows'), 1)
                self.assertFalse(output.exists())
                self.assertIn('no Windows allocation', summary.read_text())
                self.assertNotIn('private denied response', summary.read_text())


if __name__ == '__main__':
    unittest.main()
