"""Check tracked Python, excluding tests only from dead-code usage/definitions."""

import argparse
import importlib.util
from pathlib import Path
import subprocess
import sys

TOOL_SETUP = 'docs/validation.md#local-tool-setup'
TOOL_MODULES = {'ruff': 'Ruff', 'vulture': 'Vulture'}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('check', choices=('format', 'lint', 'deadcode'))
    check = parser.parse_args().check
    root = Path(__file__).resolve().parent.parent
    tool = 'vulture' if check == 'deadcode' else 'ruff'
    if importlib.util.find_spec(tool) is None:
        print(
            f'{TOOL_MODULES[tool]} is not installed for {sys.executable}; '
            f'set up the pinned tools per {TOOL_SETUP}',
            file=sys.stderr,
        )
        return 2
    tracked = (
        subprocess.check_output(['git', 'ls-files', '-z', '--', '*.py'], cwd=root)
        .decode()
        .split('\0')
    )
    files = [name for name in tracked if name]
    if not files:
        parser.error('No tracked Python files found')
    if check == 'deadcode':
        files = [
            name for name in files if not (name.startswith('tests/') or name.endswith('_test.py'))
        ]
        command = ['vulture', '--min-confidence', '60']
    elif check == 'format':
        command = ['ruff', 'format', '--check']
    else:
        command = ['ruff', 'check']
    return subprocess.call([sys.executable, '-m', *command, *files], cwd=root)


if __name__ == '__main__':
    raise SystemExit(main())
