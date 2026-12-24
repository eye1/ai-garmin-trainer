"""Prior-release selection, download verification and upgraded-program contracts; no provider."""

import contextlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest import mock

from release_set_test import write_platform
import windows_release
import windows_upgrade as upgrade


def release(tag, names=None, *, draft=False, prerelease=False):
    version = tag[1:]
    names = upgrade.triple(version) if names is None else names
    return {
        'tag_name': tag,
        'draft': draft,
        'prerelease': prerelease,
        'assets': [
            {'name': name, 'id': index + 1, 'size': 10, 'digest': None}
            for index, name in enumerate(names)
        ],
    }


class ResolveTests(unittest.TestCase):
    def test_no_prior_outbeat_windows_release_is_the_distinct_unavailable_outcome(self):
        legacy = release(
            'v0.1.4',
            [
                'Garmin-Trainer-0.1.4-windows-x64-setup.exe',
                'Garmin-Trainer-0.1.4-windows-x64-setup.exe.sha256',
                'release-windows-x64.json',
            ],
        )
        mac_only = release('v0.2.0', ['Outbeat-0.2.0-macos-arm64.dmg'])
        self.assertIsNone(upgrade.resolve('0.3.0', [legacy, mac_only]))
        self.assertIsNone(upgrade.resolve('0.3.0', []))
        self.assertNotEqual(upgrade.UNAVAILABLE, upgrade.AVAILABLE)
        self.assertIn('no prior Outbeat Windows release', upgrade.UNAVAILABLE)

    def test_newest_older_stable_published_outbeat_release_is_selected(self):
        releases = [
            release('v0.3.0'),
            release('v0.3.1'),
            release('v0.4.0'),
            release('v0.3.2', draft=True),
            release('v0.3.3-rc.1', prerelease=True),
            release('v0.10.0'),
        ]
        selected = upgrade.resolve('0.4.0', releases)
        self.assertEqual(selected['tag'], 'v0.3.1')
        self.assertEqual([a['name'] for a in selected['assets']], upgrade.triple('0.3.1'))
        self.assertEqual(upgrade.resolve('0.11.0', releases)['tag'], 'v0.10.0')
        self.assertIsNone(upgrade.resolve('0.3.0', releases))

    def test_incomplete_prior_triple_refuses_instead_of_skipping(self):
        incomplete = release('v0.3.0', upgrade.triple('0.3.0')[:2])
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            upgrade.resolve('0.4.0', [incomplete])


class FetchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.published = write_platform(self.root / 'published', 'windows-x64', version='0.3.0')
        self.files = {path.name: path.read_bytes() for path in self.published.parent.iterdir()}

    def fresh(self, name):
        path = self.root / name
        path.mkdir()
        return path

    def prior(self, **digests):
        return {
            'tag': 'v0.3.0',
            'version': '0.3.0',
            'assets': [
                {
                    'name': name,
                    'id': index + 1,
                    'size': len(self.files[name]),
                    'digest': digests.get(name),
                }
                for index, name in enumerate(upgrade.triple('0.3.0'))
            ],
        }

    def download(self, files):
        names = {index + 1: name for index, name in enumerate(upgrade.triple('0.3.0'))}

        def api(endpoint, output=None, **_):
            output.write_bytes(files[names[int(endpoint.rsplit('/', 1)[1])]])

        return mock.patch.object(upgrade, 'api', side_effect=api)

    def test_verified_prior_triple_matches_its_published_record(self):
        with self.download(self.files):
            record = upgrade.fetch(self.prior(), self.fresh('prior'))
        self.assertEqual(record['version'], '0.3.0')

    def test_checksum_size_digest_or_record_mismatch_refuses(self):
        installer = upgrade.triple('0.3.0')[0]
        tampered = {**self.files, installer: b'x' * len(self.files[installer])}
        cases = [
            (self.prior(), tampered, 'changed'),
            (self.prior(**{installer: 'sha256:' + '0' * 64}), self.files, 'digest'),
        ]
        for index, (prior, files, message) in enumerate(cases):
            with (
                self.subTest(message=message),
                self.download(files),
                self.assertRaisesRegex(ValueError, message),
            ):
                upgrade.fetch(prior, self.fresh('prior-' + str(index)))
        record = json.loads(self.files[windows_release.RECORD])
        record['version'] = '0.2.9'
        with self.download({**self.files, windows_release.RECORD: json.dumps(record).encode()}):
            with self.assertRaises(ValueError):
                upgrade.fetch(self.prior(), self.fresh('prior-record'))


class SchemaTests(unittest.TestCase):
    def check(self, prior, current):
        record = {'commit': 'a' * 40}
        with (
            mock.patch.object(upgrade, 'git', return_value='source'),
            mock.patch.object(upgrade.release_preflight, 'schema', side_effect=[prior, current]),
        ):
            return upgrade.check_schema(record)

    def test_prior_schema_startup_can_upgrade_is_accepted(self):
        self.assertEqual(self.check(30, 30), (30, 30))
        self.assertEqual(self.check(30, 31), (30, 31))
        self.assertEqual(self.check(26, 31), (26, 31))

    def test_prior_schema_startup_cannot_upgrade_is_refused(self):
        for prior, current in [(25, 31), (31, 30)]:
            with self.subTest(prior=prior), self.assertRaisesRegex(ValueError, 'cannot upgrade'):
                self.check(prior, current)


class UpgradeResultTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name).resolve() / 'trainer.sqlite'
        self.write(self.database, 30, 'Run 10 km')
        self.before = upgrade.user_rows(self.database)
        self.backup = self.database.parent / 'backups/trainer.sqlite.schema-30-to-31.backup.sqlite'

    def write(self, path, schema, goal):
        with contextlib.closing(sqlite3.connect(path)) as database, database:
            database.execute('create table if not exists app_metadata(key text primary key, value)')
            database.execute('create table if not exists trainer_profile(goals)')
            database.execute(
                "insert or replace into app_metadata values('schema_version',?)", (str(schema),)
            )
            database.execute('delete from trainer_profile')
            database.execute('insert into trainer_profile values(?)', (goal,))

    def upgraded(self):
        self.backup.parent.mkdir()
        self.write(self.backup, 30, 'Run 10 km')
        self.write(self.database, 31, 'Run 10 km')
        with contextlib.closing(sqlite3.connect(self.database)) as database, database:
            database.execute("alter table trainer_profile add column added default 'new'")

    def check(self):
        upgrade.check_upgrade(self.database, self.before, 30, 31)

    def test_upgraded_data_with_its_prior_backup_passes(self):
        self.upgraded()
        self.check()

    def test_missing_upgrade_changed_rows_or_wrong_backup_refuse(self):
        with self.assertRaisesRegex(ValueError, 'did not upgrade'):
            self.check()
        self.upgraded()
        self.write(self.backup, 31, 'Run 10 km')
        with self.assertRaisesRegex(ValueError, 'backup'):
            self.check()
        self.write(self.backup, 30, 'Run 10 km')
        with contextlib.closing(sqlite3.connect(self.database)) as database, database:
            database.execute("update trainer_profile set goals='Changed'")
        with self.assertRaisesRegex(ValueError, 'User rows changed'):
            self.check()

    def test_unchanged_schema_keeps_no_backup(self):
        upgrade.check_upgrade(self.database, self.before, 30, 30)
        self.backup.parent.mkdir()
        with self.assertRaisesRegex(ValueError, 'must not create'):
            upgrade.check_upgrade(self.database, self.before, 30, 30)


class UpgradedProgramTests(unittest.TestCase):
    expected = {'garmin-trainer-desktop.exe': 'a' * 64, 'resources/new.js': 'b' * 64}
    prior = {'garmin-trainer-desktop.exe': '0' * 64, 'resources/old.js': 'c' * 64}

    def check(self, actual):
        with mock.patch.object(upgrade.app, 'inventory', return_value=actual):
            return upgrade.upgraded_program(Path('program'), self.expected, self.prior)

    def test_candidate_files_exact_and_only_unchanged_prior_leftovers_reported(self):
        actual = {**self.expected, 'uninstall.exe': 'd' * 64, 'resources/old.js': 'c' * 64}
        installed, stale = self.check(actual)
        self.assertEqual(installed, actual)
        self.assertEqual(stale, {'resources/old.js': 'c' * 64})
        self.assertEqual(self.check({**self.expected, 'uninstall.exe': 'd' * 64})[1], {})

    def test_missing_changed_or_foreign_program_files_refuse(self):
        for actual in [
            {**self.prior, 'uninstall.exe': 'd' * 64},
            {**self.expected, 'resources/new.js': 'e' * 64, 'uninstall.exe': 'd' * 64},
            {**self.expected},
            {**self.expected, 'uninstall.exe': 'd' * 64, 'resources/old.js': 'f' * 64},
            {**self.expected, 'uninstall.exe': 'd' * 64, 'foreign.dll': 'f' * 64},
        ]:
            with self.subTest(actual=sorted(actual)), self.assertRaises(ValueError):
                self.check(actual)


class OlderTests(unittest.TestCase):
    def test_semver_order_and_stable_prior_only(self):
        self.assertTrue(upgrade.older('0.10.0', '0.9.9'))
        self.assertFalse(upgrade.older('0.3.0', '0.3.0'))
        self.assertTrue(upgrade.older('0.4.0-rc.1', '0.3.9'))
        with self.assertRaises(ValueError):
            upgrade.older('0.4.0', '0.3.0-rc.1')


if __name__ == '__main__':
    unittest.main()
