"""Keep tracked Windows-specific code and enrolled tests in the nightly path set."""

import re
import subprocess
import unittest
from pathlib import Path

from nightly_gate import is_windows_path

ROOT = Path(__file__).resolve().parents[2]
SOURCE_SUFFIXES = {
    '.rs',
    '.toml',
    '.py',
    '.js',
    '.jsx',
    '.mjs',
    '.cjs',
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.yml',
    '.yaml',
    '.json',
    '.ps1',
    '.sh',
    '.cmd',
    '.bat',
    '.nsi',
    '.html',
    '.swift',
}
WINDOWS_MARKER = re.compile(
    r'#\s*\[\s*cfg\s*\(\s*windows\s*\)\s*\]'
    r'|\btarget_os\s*=\s*"windows"'
    r'|[\'\"]win32[\'\"]'
    r'|\bos\.name\s*==\s*[\'\"]nt[\'\"]'
    r'|\bpwsh\b',
)


class WindowsPathsTests(unittest.TestCase):
    def test_tracked_windows_specific_source_is_in_nightly_path_set(self):
        tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT, timeout=10)
        outside = []
        for path in tracked.decode('utf-8').split('\0'):
            source = ROOT / path
            if (
                source.suffix in SOURCE_SUFFIXES
                and not is_windows_path(path)
                and not source.is_symlink()
                and source.is_file()
                and WINDOWS_MARKER.search(source.read_text(encoding='utf-8'))
            ):
                outside.append(path)
        self.assertEqual(outside, [], 'Windows-specific source outside the nightly path set')

    def test_every_enrolled_focused_test_is_in_nightly_path_set(self):
        workflow = (ROOT / '.github/workflows/windows-tests.yml').read_text(encoding='utf-8')
        enrolled = re.search(r'npx vitest run (.*?)--test-timeout=', workflow, re.DOTALL)
        self.assertIsNotNone(enrolled)
        self.assertEqual([path for path in enrolled[1].split() if not is_windows_path(path)], [])


if __name__ == '__main__':
    unittest.main()
