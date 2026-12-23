"""Runner admission and final artifact verification stay inside preparation."""

import contextlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import summary_settings
import table_smoke


class PreparationOrderTests(unittest.TestCase):
    def exercise(self, module):
        events = []
        locked = False
        inventory = {}
        verified = {'provenance': {'sourceFingerprint': 'source'}}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            bundle = root / 'bundle'
            bundle.mkdir()
            database = root / 'seed.sqlite'
            database.touch()
            run = MagicMock()
            run.root = root / 'run'
            run.bundle = bundle
            run.binary = 'binary'
            run.original = 'original'
            run.id = 'run-id'
            run.origin = 'origin'
            run.http.return_value = {'origin': 'origin'}
            observer = MagicMock()
            prepared = MagicMock(database=database, original='original')

            @contextlib.contextmanager
            def preparation(*_args):
                nonlocal locked
                locked = True
                events.append('acquire')
                try:
                    yield verified, inventory
                finally:
                    events.append('release')
                    locked = False

            def check(label, result=None):
                def action(*_args, **_kwargs):
                    self.assertTrue(locked, label + ' must be under preparation lock')
                    events.append(label)
                    return result

                return action

            def construct(*_args, **kwargs):
                self.assertIs(kwargs['verified'], verified)
                return check('construct', run)()

            run.start.side_effect = check('start')
            run.settings_action.side_effect = lambda action: (
                {
                    'technicalControlsAbsent': True,
                    'automaticHistory': True,
                    'historyDateVisible': False,
                }
                if action == 'observe' and 'historyRequired' not in events
                else {
                    'saveSubmitted': False,
                    'historyValidationBlocked': True,
                    'historyValueMissing': True,
                    'historyDateVisible': True,
                    'historyDateRequired': True,
                }
                if action == 'observe'
                else events.append(action)
            )
            models = (200, {'available': False, 'options': []})
            metadata = iter(
                [
                    {'initial': True},
                    {'model': 'gpt-6-luna'},
                    {'model': summary_settings.CLOUD_CHOICE},
                    {'enabled': False},
                    {'enabled': True, 'model': summary_settings.SUMMARY_CHOICE},
                    {'enabled': False},
                ]
            )
            config = {'fields': {'SUMMARY_MODEL': summary_settings.CLOUD_CHOICE}, 'keys': {}}
            common = [
                patch.object(
                    sys, 'argv', ['smoke', '--scratch', str(root), '--bundle', str(bundle)]
                ),
                patch.object(module, 'ordinary_preparation', preparation),
                patch.object(module.os, 'umask'),
                patch.object(module, 'source_identity', return_value='source'),
                patch.object(module, 'audit', side_effect=check('audit', inventory)),
                patch.object(module, 'Observer', side_effect=check('observer', observer)),
                patch.object(module, 'readonly', return_value=MagicMock()),
                patch.object(module, 'fingerprint', return_value='original'),
                patch.object(module, 'private_json'),
            ]
            if module is table_smoke:
                common += [
                    patch.object(module, 'OrdinaryRun', side_effect=construct),
                    patch.object(module.subprocess, 'run', side_effect=check('seed')),
                    patch.object(module.resources, 'directory', side_effect=lambda path: path),
                    patch.object(module.resources, 'file_created'),
                    patch.object(module, 'scenario', side_effect=check('scenario', [])),
                ]
            else:
                common += [
                    patch.object(module, 'HistoryRun', side_effect=construct),
                    patch.object(module, 'prepare', side_effect=check('prepare', prepared)),
                    patch.object(module, 'prepare_settings'),
                    patch.object(module, 'metadata', side_effect=lambda _run: next(metadata)),
                    patch.object(module, 'default_summary', return_value=True),
                    patch.object(module, 'api', return_value=models),
                    patch.object(module, 'json_document', return_value=(None, config)),
                    patch.object(module, 'captures', return_value=[]),
                    patch.object(module, 'save', return_value=[]),
                    patch.object(module, 'verify_saved'),
                ]
            with contextlib.ExitStack() as stack:
                for item in common:
                    stack.enter_context(item)
                module.main.__wrapped__()
            self.assertEqual(events[0], 'acquire')
            self.assertEqual(events[-1], 'release')
            self.assertIn('start', events)
            self.assertGreater(events.index('audit'), events.index('start'))
            self.assertLess(events.index('audit'), events.index('release'))

    def test_table_audits_and_runs_under_lock(self):
        self.exercise(table_smoke)

    def test_summary_settings_audits_and_runs_under_lock(self):
        self.exercise(summary_settings)

    def test_both_runners_reject_stale_provenance_before_preparing_runs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            bundle = root / 'bundle'
            bundle.mkdir()

            @contextlib.contextmanager
            def preparation(*_args):
                yield {'provenance': {'sourceFingerprint': 'stale'}}, {}

            for module, constructor in (
                (table_smoke, 'OrdinaryRun'),
                (summary_settings, 'HistoryRun'),
            ):
                with self.subTest(module=module.__name__), contextlib.ExitStack() as stack:
                    stack.enter_context(
                        patch.object(
                            sys, 'argv', ['smoke', '--scratch', str(root), '--bundle', str(bundle)]
                        )
                    )
                    stack.enter_context(patch.object(module.os, 'umask'))
                    stack.enter_context(
                        patch.object(module, 'source_identity', return_value='current')
                    )
                    stack.enter_context(patch.object(module, 'ordinary_preparation', preparation))
                    run = stack.enter_context(patch.object(module, constructor))
                    with self.assertRaises(ValueError):
                        module.main.__wrapped__()
                    run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
