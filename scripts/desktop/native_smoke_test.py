import contextlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from native_smoke import Run, canonical, fingerprint, readonly
import writer_lock


class OwnershipTests(unittest.TestCase):
    def test_fresh_onboarding_enrolls_preparation_and_new_database_as_distinct_inodes(self):
        import smoke_resources as resources

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            root.chmod(0o700)
            source = root / 'authored.sqlite'
            with sqlite3.connect(source) as db:
                db.execute('create table example(id integer)')
                db.execute('insert into example values(1)')
            paths = []

            @resources.invocation
            def scenario():
                scratch = resources.configure(root)
                with self.assertRaisesRegex(ValueError, 'ordinary onboarding'):
                    Run(scratch, source, 'a' * 64, fresh_database=True)
                run = Run(scratch, source, 'a' * 64, ordinary=True, fresh_database=True)
                prepared = run.root / 'prepared-populated.sqlite'
                self.assertTrue(prepared.exists())
                self.assertFalse(run.database.exists())
                before = prepared.stat().st_ino
                with run.database.open('xb'):
                    pass
                run.database.chmod(0o600)
                with sqlite3.connect(run.database) as created:
                    created.execute('create table fresh(id integer)')
                resources.file_created(run.database)
                self.assertNotEqual(run.database.stat().st_ino, before)
                paths.extend((prepared, run.database))

            scenario()
            self.assertTrue(all(not path.exists() for path in paths))
            with sqlite3.connect(source) as db:
                self.assertEqual(db.execute('select * from example').fetchall(), [(1,)])

    def test_profile_and_model_restart_evidence_remain_exclusive_and_distinct(self):
        from unittest.mock import Mock

        with tempfile.TemporaryDirectory() as directory:
            run = object.__new__(Run)
            run.root = Path(directory).resolve()
            run.pids = [10, 11]
            run.other_profile_hash = 'unchanged'
            for name in ['stop', 'start', 'command', 'wait']:
                setattr(run, name, Mock())
            run.other_profile_fields = Mock(return_value='unchanged')
            run.verify_restart('owned', 'sentinel')
            first = (run.root / 'restart.json').read_bytes()
            run.verify_restart('owned', 'sentinel', kind='model')
            self.assertEqual((run.root / 'restart.json').read_bytes(), first)
            self.assertTrue((run.root / 'model-restart.json').exists())
            self.assertEqual((run.root / 'model-restart.json').stat().st_mode & 0o777, 0o600)
            with self.assertRaisesRegex(ValueError, 'Unknown finite'):
                run.verify_restart('owned', 'sentinel', kind='../private')
            self.assertEqual(run.stop.call_count, 2)

    def test_synthetic_provider_preparation_and_persistence_are_finite_debug_only(self):
        from settings_smoke import verify_keys

        initial = {
            'OPENAI_API_KEY': 'synthetic-openai-original',
            'DEEPSEEK_API_KEY': 'synthetic-deepseek-original',
        }
        verify_keys(initial)
        verify_keys({'OPENAI_API_KEY': 'synthetic-openai-replacement'}, edited=True)
        for keys in [{}, {'OPENAI_API_KEY': 'private'}, {**initial, 'unknown': 'private'}]:
            with self.assertRaises(ValueError):
                verify_keys(keys)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'source.sqlite'
            with sqlite3.connect(source) as db:
                db.execute('create table example(id integer)')
            with self.assertRaisesRegex(ValueError, 'debug Settings'):
                Run(root, source, 'a' * 64, ordinary=True, synthetic_provider_fields=True)
            run = Run(root, source, 'a' * 64, synthetic_provider_fields=True)
            saved = json.loads((run.root / 'config/settings-v2.json').read_text())
            verify_keys(saved['keys'])
            self.assertEqual(saved['fields']['AI_PROVIDER'], 'ollama')
            self.assertEqual(run.launches, 0)

    def test_settings_grouped_save_receipt_accepts_only_exact_synthetic_catalog(self):
        from copy import deepcopy
        import uuid
        from settings_smoke import verify_catalog

        providers = ['openai', 'deepseek', 'ollama', 'openrouter']
        entries = [
            dict(
                id='entry_legacy_' + provider,
                provider=provider,
                modelId=f'synthetic/{provider}:Case',
                displayName='Synthetic model',
            )
            for provider in providers
        ]
        entries += [
            dict(
                id='entry_' + str(uuid.uuid4()),
                provider=provider,
                modelId=f'synthetic/{provider}:Second',
            )
            for provider in providers
        ]
        catalog = dict(version=1, entries=entries, defaultEntryId=None)
        verify_catalog(catalog)
        for case in [
            'text',
            'identity',
            'name',
            'provider',
            'default',
            'extra',
            'order',
            'duplicate',
        ]:
            changed = deepcopy(catalog)
            if case == 'text':
                changed['entries'][4]['modelId'] = 'private'
            if case == 'identity':
                changed['entries'][4]['id'] = 'entry_not_uuid'
            if case == 'name':
                changed['entries'][4]['displayName'] = 'private'
            if case == 'provider':
                changed['entries'][4]['provider'] = 'ollama'
            if case == 'default':
                changed['defaultEntryId'] = 'entry_legacy_ollama'
            if case == 'extra':
                changed['secret'] = 'private'
            if case == 'order':
                changed['entries'].reverse()
            if case == 'duplicate':
                changed['entries'][5]['id'] = changed['entries'][4]['id']
            with self.subTest(case=case), self.assertRaises(ValueError):
                verify_catalog(changed)

    def test_online_backup_is_independent_private_and_does_not_change_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'populated.sqlite'
            with contextlib.closing(sqlite3.connect(source)) as db:
                db.execute('pragma journal_mode=wal')
                db.execute('create table example (id integer, value text)')
                db.execute('insert into example values (1, "test fixture")')
                db.commit()
                baseline = fingerprint(db)
                first = Run(root, source, 'a' * 64)
                second = Run(root, source, 'a' * 64)
                self.assertNotEqual(first.root, second.root)
                self.assertNotEqual(first.config['token'], second.config['token'])
                self.assertEqual(fingerprint(db), baseline)
            for run in [first, second]:
                self.assertEqual(run.database.stat().st_mode & 0o777, 0o600)
                self.assertEqual(run.root.stat().st_mode & 0o777, 0o700)
                settings = json.loads((run.root / 'config/settings-v2.json').read_text())
                self.assertEqual(settings['version'], 2)
                self.assertEqual(settings['keys'], {})
                with contextlib.closing(readonly(run.database)) as copy:
                    self.assertEqual(fingerprint(copy), baseline)
                with patch('native_smoke.os.killpg') as kill:
                    run.pids = [1234]
                    run.stop()
                    kill.assert_not_called()

    def test_health_preparation_is_bounded_copy_only_prelaunch_and_never_repeated(self):
        from datetime import date, timedelta

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'populated.sqlite'
            with contextlib.closing(sqlite3.connect(source)) as db:
                db.execute(
                    'create table daily_health(date text primary key, availability text, steps real)'
                )
                db.executemany(
                    'insert into daily_health values (?, ?, ?)',
                    [
                        ((date(2026, 1, 31) - timedelta(days=index)).isoformat(), 'partial', index)
                        for index in range(30)
                    ],
                )
                db.commit()
                baseline = fingerprint(db)
                run = Run(root, source, 'a' * 64)
                run.prepare_health_comparison()
                self.assertEqual(fingerprint(db), baseline)
            with contextlib.closing(readonly(run.database)) as copy:
                self.assertEqual(fingerprint(copy)['counts']['daily_health'], 29)
                self.assertIsNone(
                    copy.execute("select date from daily_health where date='2026-01-21'").fetchone()
                )
                self.assertEqual(
                    copy.execute(
                        "select count(*) from daily_health where availability='partial'"
                    ).fetchone()[0],
                    29,
                )
            gapped = Run(root, run.database, 'a' * 64)
            with contextlib.closing(readonly(gapped.database)) as copy:
                gapped_before = fingerprint(copy)
            gapped.prepare_health_comparison()
            with contextlib.closing(readonly(gapped.database)) as copy:
                self.assertEqual(fingerprint(copy), gapped_before)
            existing = json.loads((gapped.root / 'health-preparation.json').read_text())
            self.assertTrue(existing['existingInputGap'])
            self.assertEqual(existing['removedDailyRowCount'], 0)
            receipt = json.loads((run.root / 'health-preparation.json').read_text())
            self.assertTrue(receipt['copyOnly'])
            self.assertEqual(receipt['removedDailyRowCount'], 1)
            with self.assertRaisesRegex(ValueError, 'unlaunched owned copy'):
                run.prepare_health_comparison()
            fresh = Run(root, source, 'a' * 64)
            fresh.launches = 1
            with self.assertRaisesRegex(ValueError, 'unlaunched owned copy'):
                fresh.prepare_health_comparison()
            empty = Run(root, source, 'a' * 64)
            with sqlite3.connect(empty.database) as copy:
                copy.execute("update daily_health set availability='complete'")
            with self.assertRaisesRegex(ValueError, 'lacks a partial'):
                empty.prepare_health_comparison()
            with contextlib.closing(readonly(empty.database)) as copy:
                self.assertEqual(fingerprint(copy)['counts']['daily_health'], 30)

    def test_failed_settlement_remains_failed_after_native_handle_is_reaped(self):
        from unittest.mock import Mock

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'populated.sqlite'
            with contextlib.closing(sqlite3.connect(source)) as db:
                db.execute('create table example(id integer)')
            run = Run(root, source, 'a' * 64)
            run.child = Mock(returncode=-9)
            run.child.poll.return_value = -9
            run.launches = 1
            lock = writer_lock.path(run.database)
            lock.touch()
            holder = sqlite3.connect(lock, timeout=0, isolation_level=None)
            holder.execute('pragma journal_mode=off')
            holder.execute('pragma locking_mode=exclusive')
            holder.execute('begin exclusive')
            self.addCleanup(holder.close)
            with (
                patch('native_smoke.time.monotonic', side_effect=[0, 20]),
                patch('native_smoke.listening', return_value=False),
                patch('native_smoke.os.killpg') as kill,
            ):
                with self.assertRaisesRegex(RuntimeError, 'shutdown incomplete'):
                    run.stop()
                self.assertIsNone(run.child)
                with self.assertRaisesRegex(RuntimeError, 'shutdown incomplete'):
                    run.stop()
                kill.assert_not_called()

    def test_client_never_retries_a_mismatched_or_failed_mutation(self):
        from unittest.mock import Mock

        for response in [{'requestId': 'wrong', 'result': {'ok': True}}, {'result': {'ok': False}}]:
            run = Run.__new__(Run)
            run.id = 'unit'
            run.observer = None
            run.http = Mock(return_value=response)
            with self.assertRaises(ValueError):
                run.command({'type': 'click', 'target': 'Save Profile'})
            self.assertEqual(run.http.call_count, 1)

    def test_daily_health_captures_require_both_boxes_in_each_size(self):
        from unittest.mock import Mock

        def masked(box, **changes):
            return {'box': box, 'color': 'rgba(0, 0, 0, 0)', 'textShadow': 'none'} | changes

        run = Run.__new__(Run)
        good = {'ok': True, 'maskedText': [masked('status'), masked('help')]}
        run.command = Mock(return_value=good)
        self.assertEqual(run.health_captures(daily=True), {'narrow': good, 'wide': good})
        for entry, error in [
            (masked('help', textShadow='rgb(255, 0, 0) 1px 1px 0px'), 'text shadow is not none'),
            (masked('help', textShadow=''), 'text shadow is not none'),
            (masked('help', color='rgb(255, 0, 0)'), 'color is not transparent'),
            (None, 'masked box missing'),
        ]:
            with self.subTest(error=error, entry=entry):
                incomplete = [masked('status')] + ([entry] if entry else [])
                run.command = Mock(side_effect=[good, {'ok': True, 'maskedText': incomplete}])
                with self.assertRaisesRegex(ValueError, f'^Health capture-wide help: {error}$'):
                    run.health_captures(daily=True)
                self.assertEqual(run.command.call_count, 2)
        run.command = Mock(return_value={'ok': True})
        with self.assertRaisesRegex(
            ValueError, '^Health capture-narrow status: masked box missing$'
        ):
            run.health_captures(daily=True)
        run.command.assert_called_once_with({'type': 'health', 'action': 'capture-narrow'})

    def test_health_scenario_is_finite_and_never_retries_failed_actions(self):
        from unittest.mock import Mock

        def command_result(command):
            nonlocal mode
            action = command.get('action')
            if action in ['daily', 'weekly', 'monthly']:
                mode = action
            if action in ['capture-narrow', 'capture-wide']:
                return daily_capture if mode == 'daily' else {'ok': True}
            return {'ok': True, 'healthPreviousEnabled': True}

        mode = 'daily'
        daily_capture = {
            'ok': True,
            'maskedText': [
                {'box': box, 'color': 'rgba(0, 0, 0, 0)', 'textShadow': 'none'}
                for box in ['status', 'help']
            ],
        }
        run = Run.__new__(Run)
        run.root = Path('/unused')
        run.wait = Mock()
        run.command = Mock(side_effect=command_result)
        with patch('native_smoke.private_json') as receipt:
            run.health_scenario(synthetic_calories=True)
            result = receipt.call_args.args[1]
            self.assertTrue(result['rangeTabsAwayBack'])
            self.assertTrue(result['syntheticCalories'])
            for case in ['calories', 'sleep-daily']:
                self.assertEqual(
                    result['captures'][case], dict.fromkeys(['narrow', 'wide'], daily_capture)
                )
            for case in ['sleep-weekly', 'sleep-monthly']:
                self.assertEqual(
                    result['captures'][case], dict.fromkeys(['narrow', 'wide'], {'ok': True})
                )
        actions = [call.args[0] for call in run.command.call_args_list]
        self.assertEqual(
            [action['action'] for action in actions if action['type'] == 'health'],
            [
                'previous',
                'next',
                'previous',
                'remember-range',
                'weekly',
                'monthly',
                'daily',
                'assert-range',
                'assert-range',
                'calories',
                'capture-narrow',
                'capture-wide',
                'daily',
                'sleep',
                'capture-narrow',
                'capture-wide',
                'weekly',
                'sleep',
                'capture-narrow',
                'capture-wide',
                'monthly',
                'sleep',
                'capture-narrow',
                'capture-wide',
                'daily',
                'latest',
            ],
        )
        self.assertFalse(any(action['type'] in ['input', 'assert'] for action in actions))
        run.command = Mock(
            side_effect=[{'healthPreviousEnabled': True}, ValueError('effect unknown')]
        )
        with self.assertRaises(ValueError):
            run.health_scenario()
        self.assertEqual(run.command.call_count, 2)
        run.command = Mock(return_value={'healthPreviousEnabled': False})
        with self.assertRaisesRegex(ValueError, 'lacks older'):
            run.health_scenario()
        self.assertEqual(run.command.call_count, 1)

    def test_supplement_scenario_is_closed_sequential_and_stops_on_first_refusal(self):
        from unittest.mock import Mock

        run = Run.__new__(Run)
        run.root = Path('/unused')
        run.wait = Mock()
        run.command = Mock(return_value={'ok': True})
        with patch('native_smoke.private_json') as receipt:
            run.supplement_scenario()
            self.assertTrue(receipt.call_args.args[1]['passed'])
        sent = [call.args[0] for call in run.command.call_args_list]
        supplement = [item['action'] for item in sent if item['type'] == 'supplement']
        self.assertEqual(
            supplement,
            [
                'health-hrv',
                'capture-narrow',
                'capture-wide',
                'health-sleep',
                'capture-narrow',
                'capture-wide',
                'health-stress',
                'capture-narrow',
                'capture-wide',
                'health-battery',
                'capture-narrow',
                'capture-wide',
                'health-vo2',
                'capture-narrow',
                'capture-wide',
                'activity-summary',
                'capture-narrow',
                'capture-wide',
                'activity-laps',
                'capture-narrow',
                'capture-wide',
                'activity-laps-end',
                'capture-narrow',
                'capture-wide',
                'activity-snow',
                'capture-narrow',
                'capture-wide',
            ],
        )
        self.assertEqual(
            [item['target'] for item in sent if item['type'] == 'click'],
            ['Back to chat', 'Activities', 'Back to chat'],
        )
        self.assertFalse(any(item['type'] in ['input', 'assert'] for item in sent))
        run.command = Mock(side_effect=ValueError('Noncanonical authored evidence refused'))
        with self.assertRaises(ValueError):
            run.supplement_scenario()
        self.assertEqual(run.command.call_count, 1)

    def test_readonly_resources_preserve_executable_node(self):
        from release_smoke import protect_resources

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            executable = root / 'node'
            data = root / 'runtime.cjs'
            executable.write_bytes(b'unit executable mode fixture')
            executable.chmod(0o700)
            data.write_bytes(b'unit data fixture')
            data.chmod(0o600)
            protect_resources(root)
            self.assertEqual(executable.stat().st_mode & 0o777, 0o500)
            self.assertEqual(data.stat().st_mode & 0o777, 0o400)

    def test_ordinary_audit_requires_supported_contract_and_excludes_legacy_admission(self):
        from release_smoke import audit, MARKERS, REQUIRED

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            file = root / 'ordinary-fixture'
            supported = b' '.join(REQUIRED) + b' smoke_result __trainerSmoke'
            file.write_bytes(supported)
            self.assertEqual(len(audit(root)), 1)
            for marker in MARKERS:
                file.write_bytes(supported + b' ' + marker)
                with self.assertRaises(ValueError):
                    audit(root)
            for required in REQUIRED:
                file.write_bytes(b' '.join(marker for marker in REQUIRED if marker != required))
                with self.assertRaises(ValueError):
                    audit(root)

    def test_reused_run_and_aliases_refuse(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            alias = root / 'alias'
            alias.symlink_to(root, target_is_directory=True)
            with self.assertRaises(ValueError):
                canonical(alias)
            with self.assertRaises(ValueError):
                canonical(Path('relative'))
            self.assertEqual(canonical(root), root)

    def test_alias_refusal_names_physical_path_and_npm_start(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            alias = root / 'alias'
            alias.symlink_to(root, target_is_directory=True)
            with self.assertRaises(ValueError) as refused:
                canonical(alias)
            message = str(refused.exception)
            self.assertIn('pwd -P', message)
            self.assertIn('npm run smoke:', message)

    def test_occupied_endpoint_never_launches_or_kills(self):
        import socket

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'populated.sqlite'
            with contextlib.closing(sqlite3.connect(source)) as db:
                db.execute('create table example (id integer)')
            run = Run(root, source, 'b' * 64)
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', run.config['port']))
                listener.listen()
                with patch('native_smoke.subprocess.Popen') as launch:
                    with self.assertRaises(ValueError):
                        run.start(root / 'not-executed')
                    launch.assert_not_called()


if __name__ == '__main__':
    os.umask(0o077)
    unittest.main()
