"""Coverage, diagnostics, and failure propagation for Python quality commands."""

import importlib.util
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
import sys
import unittest
from unittest.mock import call, patch

spec = importlib.util.spec_from_file_location(
    'python_quality', Path(__file__).resolve().parents[1] / 'python_quality.py'
)
quality = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quality)


class PythonQualityTest(unittest.TestCase):
    def test_tracked_coverage_and_nonzero_status(self):
        files = b'scripts/a.py\0tests/case.py\0scripts/a_test.py\0scripts/b.py\0'
        for check, command, selected in [
            (
                'format',
                ['ruff', 'format', '--check'],
                ['scripts/a.py', 'tests/case.py', 'scripts/a_test.py', 'scripts/b.py'],
            ),
            (
                'lint',
                ['ruff', 'check'],
                ['scripts/a.py', 'tests/case.py', 'scripts/a_test.py', 'scripts/b.py'],
            ),
            ('deadcode', ['vulture', '--min-confidence', '60'], ['scripts/a.py', 'scripts/b.py']),
        ]:
            with (
                self.subTest(check=check),
                patch.object(sys, 'argv', ['quality', check]),
                patch.object(quality.subprocess, 'check_output', side_effect=(files, b'')) as git,
                patch.object(quality.subprocess, 'call', return_value=17) as run,
                patch.object(quality.importlib.util, 'find_spec', return_value=object()),
                redirect_stderr(StringIO()) as stderr,
            ):
                self.assertEqual(quality.main(), 17)
                root = Path(quality.__file__).resolve().parent.parent
                self.assertEqual(
                    git.call_args_list,
                    [
                        call(['git', 'ls-files', '-z', '--', '*.py'], cwd=root),
                        call(
                            [
                                'git',
                                'ls-files',
                                '-z',
                                '--others',
                                '--exclude-standard',
                                '--',
                                '*.py',
                            ],
                            cwd=root,
                        ),
                    ],
                )
                run.assert_called_once_with([sys.executable, '-m', *command, *selected], cwd=root)
                self.assertEqual(stderr.getvalue(), '')

    def test_untracked_advisory_matches_check_scope(self):
        tests = b'tests/new_case.py\0scripts/new_case_test.py\0'
        changed = tests + b'scripts/new helper.py\0'
        for check, untracked, count in [
            ('format', changed, 3),
            ('lint', changed, 3),
            ('deadcode', changed, 1),
            ('deadcode', tests, 0),
        ]:
            with (
                self.subTest(check=check, count=count),
                patch.object(sys, 'argv', ['quality', check]),
                patch.object(
                    quality.subprocess, 'check_output', side_effect=(b'a.py\0', untracked)
                ),
                patch.object(quality.subprocess, 'call', return_value=0) as run,
                patch.object(quality.importlib.util, 'find_spec', return_value=object()),
                redirect_stderr(StringIO()) as stderr,
            ):
                self.assertEqual(quality.main(), 0)
                inputs = [arg for arg in run.call_args.args[0][3:] if arg.endswith('.py')]
                self.assertEqual(inputs, ['a.py'])
                message = stderr.getvalue()
                if count:
                    self.assertIn(f'skipped untracked files ({count})', message)
                    self.assertIn('stage only the intended files', message)
                else:
                    self.assertEqual(message, '')

    def test_missing_tool_fails_with_name_and_setup_link(self):
        files = b'scripts/a.py\0'
        for check, tool in [('format', 'Ruff'), ('lint', 'Ruff'), ('deadcode', 'Vulture')]:
            with (
                self.subTest(check=check),
                patch.object(sys, 'argv', ['quality', check]),
                patch.object(quality.subprocess, 'check_output', return_value=files),
                patch.object(quality.subprocess, 'call', return_value=0) as run,
                patch.object(quality.importlib.util, 'find_spec', return_value=None),
                redirect_stderr(StringIO()) as stderr,
            ):
                self.assertNotEqual(quality.main(), 0)
                run.assert_not_called()
                message = stderr.getvalue()
                self.assertIn(tool, message)
                self.assertIn('docs/validation.md#local-tool-setup', message)


if __name__ == '__main__':
    unittest.main()
