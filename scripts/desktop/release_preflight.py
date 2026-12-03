"""Cheap prospective disclosure checks; no artifact, provider or approval authority."""

import json
import re

import platform_target
from release_metadata import REPOSITORY, git, version_value
from ordinary_identity import document

SCHEMA_PATH = 'src/lib/db/migrations.ts'
WINDOWS = (
    'Windows 11 x64',
    'no Authenticode verified publisher',
    'automated checks on Windows 11 (ARM runner, emulated x64) and Windows Server 2025 x64',
    'Windows 10 and Windows on ARM are not supported',
)
WINDOWS_HANDS_ON = 'Windows 11 x64 was also hands-on tested on a real PC for this release'
HANDS_ON_WORD = 'hands-on'
MACOS = (
    'macOS',
    'not notarized',
    'minimum macOS 12.0 is not minimum-OS certification',
)
RECOVERY = (
    'explicit database upgrade',
    'prior compatible app',
    'database backup and settings',
)
WINDOWS_MIGRATION = 'Windows existing-database migration via the source CLI is not qualified'
CONTEXT = {'version', 'platforms', 'baseline', 'schema'}


def schema(text):
    values = re.findall(r'^export const LATEST_SCHEMA_VERSION = ([1-9][0-9]*);$', text, re.M)
    if len(values) != 1:
        raise ValueError('Preflight needs one source LATEST_SCHEMA_VERSION')
    return int(values[0])


def context(root, path, version):
    value = document(path)
    if not isinstance(value, dict) or set(value) - {'windowsHandsOn'} != CONTEXT:
        raise ValueError('Preflight context requires version, platforms, baseline and schema')
    if version_value(value['version']) != version:
        raise ValueError('Preflight context version differs from selected notes')
    platforms = value['platforms']
    if (
        not isinstance(platforms, list)
        or not platforms
        or any(item not in platform_target.PLATFORMS for item in platforms)
        or len(set(platforms)) != len(platforms)
    ):
        raise ValueError('Preflight requires explicit unique supported platforms')
    if (platform_target.WINDOWS in platforms) != (type(value.get('windowsHandsOn')) is bool):
        raise ValueError(
            'Windows context requires an explicit boolean windowsHandsOn; other contexts omit it'
        )
    baseline = value['baseline']
    if (
        not isinstance(baseline, dict)
        or set(baseline) != {'commit', 'version', 'schema'}
        or not isinstance(baseline['commit'], str)
        or not re.fullmatch(r'[0-9a-f]{40}', baseline['commit'])
        or type(baseline['schema']) is not int
        or type(value['schema']) is not int
    ):
        raise ValueError('Preflight baseline needs full commit, version and integer schema')
    version_value(baseline['version'])
    commit = baseline['commit']
    git(root, 'merge-base', '--is-ancestor', commit, 'HEAD')
    prior = json.loads(git(root, 'show', commit + ':package.json'))['version']
    old_schema = schema(git(root, 'show', commit + ':' + SCHEMA_PATH))
    current_schema = schema((root / SCHEMA_PATH).read_text())
    if (prior, old_schema, current_schema) != (
        baseline['version'],
        baseline['schema'],
        value['schema'],
    ) or old_schema > current_schema:
        raise ValueError('Preflight baseline/current source version or schema contradicts context')
    return value


def validate(root, notes, version, path):
    value = context(root, path, version)
    baseline = value['baseline']
    old, new = baseline['schema'], value['schema']
    required = [
        'unsigned',
        'matching source CLI',
        'stopped owner',
        'verified backups',
        'startup never upgrades them',
        'Bundled notices are not redistribution authorization',
    ]
    forbidden = []
    if platform_target.WINDOWS in value['platforms']:
        if old != new:
            raise ValueError(
                'A release including Windows changes the database schema '
                f'({old} → {new}); Windows migration is unqualified, so this needs a separate '
                'operator decision before any cut'
            )
        required.extend([*WINDOWS, WINDOWS_MIGRATION])
        if value['windowsHandsOn']:
            required.append(WINDOWS_HANDS_ON)
        else:
            forbidden.append(HANDS_ON_WORD)
    if platform_target.MACOS in value['platforms']:
        required.extend(MACOS)
    if old == new:
        required.append(f'No database schema change: {old} → {new}.')
    else:
        required.extend(RECOVERY)
        required.append(
            f'Version {baseline["version"]} uses schema {old}; this release uses schema {new}.'
        )
    text = notes.replace('**', '').casefold()

    def present(item):
        return re.search(r'(?<!\w)' + re.escape(item.casefold()) + r'(?!\w)', text)

    missing = [item for item in required if not present(item)]
    if missing:
        raise ValueError('Release disclosure missing: ' + '; '.join(missing))
    contradicted = [item for item in forbidden if present(item)]
    if contradicted:
        raise ValueError('Release disclosure contradicts context: ' + '; '.join(contradicted))
    declarations = re.findall(
        r'Version ([0-9A-Za-z.-]+) uses schema ([0-9]+); this release uses schema ([0-9]+)\.', notes
    )
    unchanged = re.findall(r'No database schema change: ([0-9]+) → ([0-9]+)\.', notes)
    if any(item != (baseline['version'], str(old), str(new)) for item in declarations) or any(
        item != (str(old), str(new)) or old != new for item in unchanged
    ):
        raise ValueError('Release schema disclosure contradicts explicit context')
    return value


def preview(root, notes, version, path):
    value = validate(root, notes, version, path)
    from release_remote import release_body, set_body
    from release_artifact import SIGNING as MACOS_SIGNING
    from windows_release import SIGNING as WINDOWS_SIGNING

    unresolved = 'UNRESOLVED — preview only'
    if value['platforms'] == [platform_target.MACOS]:
        body = release_body(
            {
                'repository': REPOSITORY,
                'commit': unresolved,
                'artifact': {'sha256': unresolved},
                'signing': MACOS_SIGNING,
            },
            notes,
        )
    else:
        body = set_body(
            {
                'repository': REPOSITORY,
                'commit': unresolved,
                'entries': [
                    {
                        'platform': item,
                        'assets': [{'sha256': unresolved}],
                        'signing': WINDOWS_SIGNING
                        if item == platform_target.WINDOWS
                        else MACOS_SIGNING,
                    }
                    for item in value['platforms']
                ],
            },
            notes,
        )
    return {
        'result': 'disclosure check only; not release eligibility',
        'body': body,
        'context': value,
    }
