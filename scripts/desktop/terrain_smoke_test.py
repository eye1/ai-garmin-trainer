from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from terrain_smoke import scenario


class TerrainContracts(unittest.TestCase):
    def run_scenario(self, fail=False):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        calls = []
        state = {
            'choicesReady': True,
            'ready': True,
            'selected': False,
            'highlighted': False,
            'compact': True,
            'partial': False,
            'capped': False,
            'contained': True,
            'paragraphVisible': True,
            'headerVisible': True,
            'gridValues': True,
            'tuningDefault': True,
            'tuned': False,
            'tuningVisible': True,
            'singleLine': True,
            'gapVisible': True,
            'edgeReached': True,
            'viewportWidth': 1280,
            'contentWidth': 1100,
            'tableWidth': 1000,
            'gapPixels': 12,
        }

        def command(value):
            calls.append(value)
            if value['type'] == 'captureView':
                return {'capture': str(Path(temporary.name) / 'unit.png')}
            if value['type'] == 'terrain':
                action = value['action']
                if action in ['supported', 'partial', 'capped']:
                    state.update(
                        selected=False,
                        highlighted=False,
                        partial=action != 'supported',
                        capped=action == 'capped',
                    )
                if action == 'toggle':
                    state.update(
                        selected=not state['selected'], highlighted=not state['highlighted']
                    )
                if action == 'tune':
                    state.update(
                        tuned=True,
                        tuningDefault=False,
                        gridValues=False,
                        selected=False,
                        highlighted=False,
                    )
                if action == 'reset':
                    state.update(tuned=False, tuningDefault=True, gridValues=True)
                if fail and action == 'start':
                    state['contained'] = False
            return dict(state)

        run = SimpleNamespace(
            root=Path(temporary.name), command=command, wait=lambda predicate, label: None
        )
        return run, calls

    def test_finite_cases_toggle_reset_twelve_grid_captures_and_three_tuning_captures(self):
        run, calls = self.run_scenario()
        captures = scenario(run)
        self.assertEqual(len(captures), 15)
        self.assertEqual(
            [entry['tuning'] for entry in captures if 'tuning' in entry],
            ['default', 'tuned', 'reset'],
        )
        self.assertEqual(
            [value['action'] for value in calls if value.get('action') in ('tune', 'reset')],
            ['tune', 'reset'],
        )
        self.assertEqual(sum(value.get('action') == 'collapse' for value in calls), 3)
        self.assertEqual(sum(value.get('action') == 'expand' for value in calls), 3)
        self.assertEqual(
            sum(
                value.get('preset') == 'medium' and value['type'] == 'captureView'
                for value in calls
            ),
            3,
        )
        self.assertEqual(
            [
                value['action']
                for value in calls
                if value['type'] == 'terrain'
                and value['action'] in ['supported', 'partial', 'capped']
            ],
            ['supported', 'partial', 'capped'],
        )
        self.assertEqual(sum(value.get('action') == 'toggle' for value in calls), 9)
        self.assertNotIn('selector', repr(calls))
        self.assertEqual(len(list(run.root.glob('terrain-*.json'))), 15)

    def test_tuning_only_keeps_all_twelve_grid_inspections(self):
        run, calls = self.run_scenario()
        self.assertEqual(len(scenario(run, tuning_captures_only=True)), 3)
        self.assertEqual(sum(value['type'] == 'inspectView' for value in calls), 12)
        self.assertEqual(sum(value['type'] == 'captureView' for value in calls), 3)
        self.assertEqual(sum(value.get('action') == 'toggle' for value in calls), 9)

    def test_desktop_fit_failure_is_not_a_pass(self):
        run, calls = self.run_scenario()
        original = run.command

        def command(value):
            result = original(value)
            if value['type'] == 'terrain':
                result['tableWidth'] = 1200
            return result

        run.command = command
        with self.assertRaisesRegex(ValueError, 'desktop fit'):
            scenario(run)
        self.assertEqual(sum(value['type'] == 'captureView' for value in calls), 1)

    def test_geometry_failure_keeps_receipt_and_never_repeats_mutation(self):
        run, calls = self.run_scenario(fail=True)
        with self.assertRaisesRegex(ValueError, 'geometry gate'):
            scenario(run)
        self.assertEqual(sum(value.get('action') == 'supported' for value in calls), 1)
        self.assertEqual(sum(value['type'] == 'captureView' for value in calls), 1)
        self.assertTrue((run.root / 'terrain-supported-wide-start.json').exists())


if __name__ == '__main__':
    unittest.main()
