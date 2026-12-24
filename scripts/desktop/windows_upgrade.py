#!/usr/bin/env python3
"""Upgrade from the previous published Outbeat Windows release to this run's candidate.

`resolve` selects the newest published stable release older than the candidate
that carries the Outbeat Windows release triple; with none it reports the fixed
outcome UNAVAILABLE, never success. `scenario` runs on a fresh hosted Windows
Server 2025 x64 runner: verify and install the prior release, save synthetic
Goals through the prior app, install the exact candidate over it, then verify
program replacement and preserved data/settings, launch the candidate so it
upgrades an older schema, then verify the backup and user rows, current
readback, owned settlement and the preserving uninstall. Legacy Garmin Trainer installers are
never selected. Nothing is uploaded.
"""

import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import time
import uuid

from native_smoke import REPO, fingerprint, private_json, readonly
import release_preflight
import release_set
from release_metadata import REPOSITORY, git, version_value
import release_timing as timing
import windows_app_smoke as app
import windows_package
import windows_release
import windows_smoke_evidence as evidence
import windows_smoke_state as state

UNAVAILABLE = 'unavailable: no prior Outbeat Windows release'
AVAILABLE = 'available'
MAX_PAGES = 5
UPGRADE_SOURCE = 'src/lib/db/desktop-preflight.ts'
SEED_PATHS = ['src', 'scripts', 'tsconfig.json', 'package.json']
RUNTIME_STATE = {
    'app_metadata',
    'conversation_history_control',
    'summary_control',
    'summary_original_boundary',
    'summary_state',
}
STAGES = [
    'priorVerify',
    'priorInstall',
    'priorSave',
    'upgradeInstall',
    'preservedAcrossUpgrade',
    'currentReadback',
    'schemaUpgrade',
    'settlement',
    'uninstall',
    'dataPreservation',
]


def semver(value):
    version_value(value)
    core, _, pre = value.partition('-')
    return tuple(int(part) for part in core.split('.')), pre


def older(candidate, other):
    """True when stable `other` precedes `candidate` in SemVer order."""
    core = semver(candidate)[0]
    other_core, other_pre = semver(other)
    if other_pre:
        raise ValueError('Only stable prior releases are compared')
    return other_core < core


def triple(version):
    installer = windows_release.asset_name(version)
    return [installer, installer + '.sha256', windows_release.RECORD]


def resolve(candidate, releases):
    """The newest older published stable release carrying the Outbeat Windows triple."""
    best = None
    for release in releases:
        tag = release.get('tag_name')
        if (
            release.get('draft') is not False
            or release.get('prerelease') is not False
            or not isinstance(tag, str)
            or not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag)
        ):
            continue
        version = tag[1:]
        names = {asset.get('name'): asset for asset in release.get('assets', [])}
        if not older(candidate, version) or windows_release.asset_name(version) not in names:
            continue
        missing = [name for name in triple(version) if name not in names]
        if missing:
            raise ValueError('Prior Outbeat Windows release is incomplete: ' + ', '.join(missing))
        if best is None or semver(version) > semver(best['version']):
            best = {
                'tag': tag,
                'version': version,
                'assets': [
                    {
                        'name': name,
                        'id': names[name]['id'],
                        'size': names[name]['size'],
                        'digest': names[name].get('digest'),
                    }
                    for name in triple(version)
                ],
            }
    return best


def api(endpoint, output=None, *, accept=None, timeout=120):
    command = ['gh', 'api', 'repos/' + REPOSITORY + endpoint]
    if accept:
        command += ['-H', 'Accept: ' + accept]
    if output is None:
        result = subprocess.run(command, capture_output=True, check=True, timeout=timeout)
        if len(result.stdout) > 4 * 1024 * 1024:
            raise ValueError('Provider response bound')
        return json.loads(result.stdout, object_pairs_hook=release_set.unique)
    with output.open('xb') as stream:
        subprocess.run(
            command, stdout=stream, stderr=subprocess.DEVNULL, check=True, timeout=timeout
        )
    return None


def published_releases():
    releases = []
    for page in range(1, MAX_PAGES + 1):
        batch = api(f'/releases?per_page=100&page={page}')
        releases.extend(batch)
        if len(batch) < 100:
            return releases
    raise ValueError('Release listing exceeds the bounded page count; selection refused')


def fetch(prior, directory):
    """Download into a new empty directory; verify checksum, record and provider digest."""
    if any(directory.iterdir()):
        raise ValueError('Fresh prior-release directory required')
    for asset in prior['assets']:
        path = directory / asset['name']
        api(
            f'/releases/assets/{asset["id"]}',
            path,
            accept='application/octet-stream',
            timeout=600,
        )
        sha, size = release_set.digest(path)
        if size != asset['size'] or asset['digest'] not in (None, 'sha256:' + sha):
            raise ValueError('Downloaded prior asset differs from provider size/digest')
    record, entry, files = release_set.entry(directory / windows_release.RECORD)
    if (
        entry['platform'] != windows_release.PLATFORM
        or record['version'] != prior['version']
        or record['tag'] != prior['tag']
        or set(files) != set(triple(prior['version']))
    ):
        raise ValueError('Prior Windows record does not describe the selected release')
    return record


def oldest_upgradable(text):
    values = re.findall(r'^const OLDEST_UPGRADABLE_SCHEMA_VERSION = ([1-9][0-9]*);$', text, re.M)
    if len(values) != 1:
        raise ValueError('Source needs one OLDEST_UPGRADABLE_SCHEMA_VERSION')
    return int(values[0])


def check_schema(record):
    """The prior release's schema and the candidate's; startup must be able to get between them."""
    git(REPO, 'merge-base', '--is-ancestor', record['commit'], 'HEAD')
    prior = release_preflight.schema(
        git(REPO, 'show', record['commit'] + ':' + release_preflight.SCHEMA_PATH)
    )
    current = release_preflight.schema((REPO / release_preflight.SCHEMA_PATH).read_text())
    oldest = oldest_upgradable((REPO / UPGRADE_SOURCE).read_text())
    if not oldest <= prior <= current:
        raise ValueError(f'Startup cannot upgrade the prior Windows schema ({prior} → {current})')
    return prior, current


def prior_source(commit, directory):
    """The prior release's own seed code, so its app gets a database at its own schema."""
    archive = subprocess.run(
        ['git', '-C', str(REPO), 'archive', '--format=tar', commit, *SEED_PATHS],
        capture_output=True,
        check=True,
        timeout=120,
    ).stdout
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(directory, filter='data')
    return directory


def user_rows(database, columns=None):
    """User rows by table; `columns` restricts a later read to what existed before."""
    with contextlib.closing(readonly(database)) as opened:
        if columns is None:
            tables = opened.execute(
                "select name from sqlite_master where type='table' and name not like 'sqlite_%'"
            ).fetchall()
            columns = {
                name: [row[1] for row in opened.execute(f'pragma table_info("{name}")')]
                for (name,) in tables
                if name not in RUNTIME_STATE
            }
        rows = {
            name: sorted(
                repr(row)
                for row in opened.execute(
                    'select ' + ','.join(f'"{c}"' for c in names) + f' from "{name}"'
                )
            )
            for name, names in columns.items()
        }
    return columns, rows


def check_upgrade(database, before, prior, current):
    """The candidate reached its schema, kept every user row and left a verified backup."""
    columns, rows = before
    if schema_version(database) != str(current):
        raise ValueError('Candidate did not upgrade the database schema')
    if user_rows(database, columns)[1] != rows:
        raise ValueError('User rows changed during the schema upgrade')
    backups = database.parent / 'backups'
    if prior == current:
        if os.path.lexists(backups):
            raise ValueError('An unchanged schema must not create a backup')
        return
    backup = backups / f'{database.name}.schema-{prior}-to-{current}.backup.sqlite'
    if (
        [path.name for path in backups.iterdir()] != [backup.name]
        or schema_version(backup) != str(prior)
        or user_rows(backup, columns)[1] != rows
    ):
        raise ValueError('Upgrade backup is missing or differs from the prior data')


def upgraded_program(program, expected, prior_payload):
    """Every candidate file exact; anything else only an unchanged previous-version file.

    A silent NSIS upgrade installs over the existing program without removing the
    previous version's files, so those that the candidate does not replace remain.
    They are reported, never relabeled as candidate payload.
    """
    actual = app.inventory(program)
    if any(actual.get(key) != value for key, value in expected.items()):
        raise ValueError('Upgraded program lacks exact candidate payload files')
    if 'uninstall.exe' not in actual:
        raise ValueError('Upgraded program lacks its generated uninstaller')
    stale = {
        key: value
        for key, value in actual.items()
        if key not in expected and key != 'uninstall.exe'
    }
    if any(prior_payload.get(key) != value for key, value in stale.items()):
        raise ValueError('Upgraded program contains files from neither release')
    return actual, stale


def schema_version(database):
    with contextlib.closing(readonly(database)) as opened:
        row = opened.execute("select value from app_metadata where key='schema_version'").fetchone()
    return row[0] if row else None


def scenario(args):
    source, _, appdata, host = app.prerequisite(evidence.SERVER)
    scratch, _ = app.allocate(args)
    timing.attach(scratch)
    outcomes = {key: 'not-run' for key in STAGES}
    started = time.monotonic()
    run = None

    def passed(*stages):
        for stage in stages:
            outcomes[stage] = 'passed'
        print(json.dumps({'stages': stages, 'outcome': 'passed'}), flush=True)

    try:
        prior = json.loads(args.prior.read_text())
        prior_record = fetch(prior, state.mkdir(scratch / 'prior'))
        prior_schema, schema = check_schema(prior_record)
        seed_source = prior_source(prior_record['commit'], state.mkdir(scratch / 'prior-source'))
        prior_installer = scratch / 'prior' / prior_record['artifact']['name']
        prior_payload = windows_release.record_payload(prior_installer, prior_record, scratch)

        def verify_prior():
            if windows_package.digest(prior_installer) != prior_record['artifact']['sha256']:
                raise ValueError('Prior installer changed')

        passed('priorVerify')
        with app.candidate(args, source, scratch) as (installer, verify_current, record, expected):
            if os.path.lexists(appdata):
                raise ValueError('Pre-existing product app-data refused')
            if not older(record['version'], prior_record['version']):
                raise ValueError('Candidate is not newer than the prior release')
            program = scratch / 'program'
            installed, registered = app.install(
                prior_installer, program, prior_payload, prior_record['version']
            )
            state.mkdir(appdata)
            marker = appdata / 'T0450-synthetic-upgrade-preservation.txt'
            state.write_file(marker, ('T0450-' + str(uuid.uuid4())).encode())
            markers = app.inventory(appdata)
            passed('priorInstall')
            run = app.InstalledRun(
                scratch,
                program,
                app.build_identity(prior_record),
                installed,
                verify_prior,
                seed_source,
            )
            run.start(run.binary)
            sentinel = run.profile_scenario()
            run.stop()
            passed('priorSave')
            with contextlib.closing(readonly(run.database)) as database:
                saved = fingerprint(database)
            rows = user_rows(run.database)
            if not all(rows[1][name] for name in ('activity', 'message', 'trainer_profile')):
                raise ValueError('Prior synthetic data is empty')
            settings = app.inventory(run.root / 'config')
            app.execute_installer(
                installer, ['/S', '/NS', '/D=' + str(program)], cwd=installer.parent
            )
            upgraded, stale = upgraded_program(program, expected, prior_payload)
            upgraded_registration = app.registration()
            app.check_registered(upgraded_registration, program, record['version'])
            passed('upgradeInstall')
            app.assert_preserved(
                run.database, saved, run.root / 'config', settings, appdata, markers
            )
            if schema_version(run.database) != str(prior_schema):
                raise ValueError('Installing changed the database schema version')
            passed('preservedAcrossUpgrade')
            run.rebind(app.build_identity(record), upgraded, verify_current)
            run.start(run.binary)
            run.readback(sentinel)
            run.denials()
            passed('currentReadback')
            run.stop()
            check_upgrade(run.database, rows, prior_schema, schema)
            passed('schemaUpgrade')
            run.check_current()
            passed('settlement')
            with contextlib.closing(readonly(run.database)) as database:
                final = fingerprint(database)
            app.uninstall(program, upgraded_registration, scratch, leftovers=stale)
            passed('uninstall')
            app.assert_preserved(
                run.database, final, run.root / 'config', settings, appdata, markers
            )
            if schema_version(run.database) != str(schema):
                raise ValueError('Database schema version changed after uninstall')
            passed('dataPreservation')
        print(
            json.dumps(
                {
                    'upgrade': 'passed',
                    'from': prior_record['version'],
                    'to': record['version'],
                    'host': host['host'],
                    'osBuild': host['osBuild'],
                    'priorSchema': prior_schema,
                    'schema': schema,
                    'stalePreviousVersionFiles': len(stale),
                    'outcomes': outcomes,
                    'elapsedSeconds': round(time.monotonic() - started, 2),
                    'uploads': 'none',
                }
            )
        )
    finally:
        if run is not None:
            try:
                run.stop()
            finally:
                for handle in run.backend_handles:
                    handle.close()
                run.pin.close()
        private_json(
            scratch / ('upgrade-outcome-' + str(uuid.uuid4()) + '.json'),
            {
                'sourceSha': source,
                'outcomes': outcomes,
                'elapsedSeconds': round(time.monotonic() - started, 2),
                'primaryAccessed': False,
            },
        )


def write_outputs(values):
    target = os.environ.get('GITHUB_OUTPUT')
    if target:
        with open(target, 'a', encoding='utf8') as stream:
            for key, value in values.items():
                stream.write(f'{key}={value}\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    selection = commands.add_parser('resolve')
    selection.add_argument('--version', required=True)
    selection.add_argument('--output', type=Path, required=True)
    upgrade = commands.add_parser('scenario')
    upgrade.add_argument('--prior', type=Path, required=True)
    upgrade.add_argument('--candidate', type=Path, required=True)
    for name in ['scratch', 'evidence']:
        upgrade.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    if args.action == 'resolve':
        prior = resolve(args.version, published_releases())
        with args.output.open('x') as stream:
            json.dump(prior, stream)
        outcome = AVAILABLE if prior else UNAVAILABLE
        write_outputs({'outcome': outcome, 'prior': prior['tag'] if prior else 'none'})
        print(json.dumps({'outcome': outcome, 'prior': prior and prior['tag']}))
        return
    state.canonical(args.candidate)
    state.canonical(args.prior)
    args.producer = args.record = None
    with timing.recording('windows-upgrade', report=True):
        scenario(args)


if __name__ == '__main__':
    main()
