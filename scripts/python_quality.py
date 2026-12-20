"""Check tracked Python, excluding tests only from dead-code usage/definitions."""

import argparse
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

TOOL_SETUP = 'docs/validation.md#local-tool-setup'
TOOL_MODULES = {'ruff': 'Ruff', 'vulture': 'Vulture'}


def python_paths(root: Path, *selection: str) -> list[str]:
    paths = subprocess.check_output(['git', 'ls-files', '-z', *selection, '--', '*.py'], cwd=root)
    return [name for name in os.fsdecode(paths).split('\0') if name]


def production_paths(paths: list[str]) -> list[str]:
    return [name for name in paths if not (name.startswith('tests/') or name.endswith('_test.py'))]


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
    files = python_paths(root)
    if not files:
        parser.error('No tracked Python files found')
    omitted = python_paths(root, '--others', '--exclude-standard')
    if check == 'deadcode':
        files = production_paths(files)
        omitted = production_paths(omitted)
        command = ['vulture', '--min-confidence', '60']
    elif check == 'format':
        command = ['ruff', 'format', '--check']
    else:
        command = ['ruff', 'check']
    if omitted:
        print(
            f'Python {check} skipped untracked files ({len(omitted)}). '
            'Review and stage only the intended files, then rerun this check.',
            file=sys.stderr,
        )
    return subprocess.call([sys.executable, '-m', *command, *files], cwd=root)


if __name__ == '__main__':
    raise SystemExit(main())
