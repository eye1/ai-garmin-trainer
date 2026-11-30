"""Cheap deterministic boundaries; actual macOS DMG/native evidence is separate."""

import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import release_artifact as artifact
import release_metadata as metadata
from release_remote import GitHub, Release, assets_for, build_preflight, release_for_tag
from release_smoke import REQUIRED
import release_timing as timing


class MetadataTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        (self.root / 'src-tauri').mkdir()
        (self.root / 'release-notes/releases').mkdir(parents=True)
        for name, value in [
            ('package.json', {'name': 'test', 'version': '0.1.0'}),
            ('package-lock.json', {'version': '0.1.0', 'packages': {'': {'version': '0.1.0'}}}),
            ('src-tauri/tauri.conf.json', {'version': '0.1.0'}),
        ]:
            (self.root / name).write_text(json.dumps(value))
        (self.root / 'src-tauri/Cargo.toml').write_text(
            '[package]\nname = "garmin-trainer-desktop"\nversion = "0.1.0"\n'
        )
        (self.root / 'src-tauri/Cargo.lock').write_text(
            '[[package]]\nname = "garmin-trainer-desktop"\nversion = "0.1.0"\n\n[[package]]\nname = "dependency"\nversion = "0.1.0"\n'
        )
        (self.root / 'release-notes/releases/0.1.0.md').write_text(
            '# Garmin Trainer 0.1.0\n\nStatus: unreleased\n\n' + metadata.WARNINGS
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_current_repository_metadata_consistent(self):
        root = Path(__file__).resolve().parents[2]
        self.assertEqual(
            metadata.check(root)[0], json.loads((root / 'package.json').read_text())['version']
        )

    def test_checks_and_prepares_only_owned_versions_in_fixture(self):
        self.assertEqual(metadata.check(self.root)[0], '0.1.0')
        with self.assertRaisesRegex(ValueError, 'prepared'):
            metadata.check(self.root, prepared=True)
        metadata.prepare(self.root, '0.2.0-rc.1', 'Reviewed synthetic future changes')
        self.assertEqual(metadata.check(self.root, prepared=True)[0], '0.2.0-rc.1')
        self.assertIn(
            'name = "dependency"\nversion = "0.1.0"',
            (self.root / 'src-tauri/Cargo.lock').read_text(),
        )
        with self.assertRaises(ValueError):
            metadata.prepare(self.root, '0.2.0-rc.1', 'no overwrite')

    def test_prepare_changes_only_the_tauri_version_token_and_refuses_ambiguity(self):
        tauri = self.root / 'src-tauri/tauri.conf.json'
        authored = '{\n  "version": "0.1.0",\n  "title": "Trainer \u2014 Settings",\n  "bundle": { "macOS": { "minimumSystemVersion": "12.0" } }\n}\n'
        tauri.write_text(authored)
        metadata.prepare(self.root, '0.1.1', 'Reviewed synthetic future changes')
        self.assertEqual(
            tauri.read_text(), authored.replace('"version": "0.1.0"', '"version": "0.1.1"')
        )
        tauri.write_text('{"version": "0.1.1", "plugin": {"version": "0.1.1"}}')
        with self.assertRaisesRegex(ValueError, 'Ambiguous Tauri'):
            metadata.prepare(self.root, '0.1.2', 'Reviewed synthetic future changes')
        self.assertFalse((self.root / 'release-notes/releases/0.1.2.md').exists())
        self.assertEqual(json.loads((self.root / 'package.json').read_text())['version'], '0.1.1')

    def fragment(self, name, *, required=True, category='Changed', body='- Note.'):
        directory = self.root / 'release-notes/unreleased'
        directory.mkdir(exist_ok=True)
        path = directory / name
        head = f'---\ntask: {name[:5]}\npr: none\ncategory: {category}\n'
        path.write_text(
            head
            + (
                'release_note_required: true\n---\n'
                if required
                else 'release_note_required: false\nreason: internal only\n---\n'
            )
            + (body if required else '')
            + '\n'
        )
        return path

    def snapshot(self):
        return {
            str(path.relative_to(self.root)): path.read_bytes()
            for path in sorted(self.root.rglob('*'))
            if path.is_file()
        }

    def test_prepare_promotes_required_fragments_and_consumes_only_them(self):
        old_note = (self.root / 'release-notes/releases/0.1.0.md').read_bytes()
        self.fragment('T0002-fix.md', category='Fixed', body='- Fixed sync.')
        self.fragment('T0001-add.md', category='Added', body='- Added thing.')
        marker = self.fragment('T0003-tests.md', required=False, category='Internal')
        (self.root / 'release-notes/unreleased/README.md').write_text('guide')
        metadata.prepare(self.root, '0.2.0')
        _, text = metadata.check(self.root, '0.2.0', prepared=True)
        self.assertTrue(text.startswith('# Outbeat 0.2.0\n\nStatus: prepared\n\n'))
        self.assertIn(
            '## Changes\n\n### Added\n\n- Added thing.\n\n### Fixed\n\n- Fixed sync.\n', text
        )
        self.assertNotIn('internal only', text)
        remaining = sorted(path.name for path in (self.root / 'release-notes/unreleased').iterdir())
        self.assertEqual(remaining, ['README.md', marker.name])
        self.assertEqual((self.root / 'release-notes/releases/0.1.0.md').read_bytes(), old_note)

    def test_prepare_with_no_required_fragments_states_no_changes(self):
        marker = self.fragment('T0003-tests.md', required=False, category='Internal')
        metadata.prepare(self.root, '0.2.0')
        _, text = metadata.check(self.root, '0.2.0', prepared=True)
        self.assertIn('\n' + metadata.fragments.NO_CHANGES + '\n', text)
        self.assertTrue(marker.exists())

    def test_reviewed_text_precedes_generated_changes_without_dropping_fragments(self):
        fragment = self.fragment('T0001-add.md', category='Added', body='- Added thing.')
        metadata.prepare(self.root, '0.2.0', 'Reviewed summary.\n')
        _, text = metadata.check(self.root, '0.2.0', prepared=True)
        self.assertLess(text.index('Reviewed summary.'), text.index('- Added thing.'))
        self.assertEqual(text.count('- Added thing.'), 1)
        self.assertFalse(fragment.exists())

    def test_refusals_leave_every_input_unchanged(self):
        self.fragment('T0001-add.md', category='Added')
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'no overwrite'):
            metadata.prepare(self.root, '0.1.0')
        with self.assertRaises(ValueError):
            metadata.prepare(self.root, 'v9')
        (self.root / 'release-notes/unreleased/T0004-bad.md').write_text('no front matter')
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'T0004-bad.md'):
            metadata.prepare(self.root, '0.2.0')
        (self.root / 'src-tauri/tauri.conf.json').write_text(
            '{"version": "0.1.0", "x": {"version": "0.1.0"}}'
        )
        (self.root / 'release-notes/unreleased/T0004-bad.md').unlink()
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'Ambiguous Tauri'):
            metadata.prepare(self.root, '0.2.0')
        self.assertEqual(before, self.snapshot())

    def test_failed_final_check_keeps_pending_fragments(self):
        fragment = self.fragment('T0001-add.md', category='Added')
        with (
            patch('release_metadata.check', side_effect=[('0.1.0', ''), ValueError('mid-write')]),
            self.assertRaisesRegex(ValueError, 'mid-write'),
        ):
            metadata.prepare(self.root, '0.2.0')
        self.assertTrue(fragment.exists())

    def test_notes_accept_current_and_former_product_headings_only(self):
        notes = self.root / 'release-notes/releases/0.1.0.md'
        for product in (metadata.PRODUCT, *metadata.FORMER_PRODUCTS):
            notes.write_text(
                metadata.heading(product, '0.1.0') + 'unreleased\n\n' + metadata.WARNINGS
            )
            self.assertEqual(metadata.check(self.root)[0], '0.1.0')
        notes.write_text('# Other Trainer 0.1.0\n\nStatus: unreleased\n\n' + metadata.WARNINGS)
        with self.assertRaisesRegex(ValueError, 'mismatched'):
            metadata.check(self.root)

    def test_malformed_versions_and_mirrors_refuse(self):
        for version in ['v1.2.3', '01.2.3', '1.2', '1.2.3+ambiguous', '../1.2.3', '1.2.3-01']:
            with self.subTest(version=version), self.assertRaises(ValueError):
                metadata.version_value(version)
        (self.root / 'src-tauri/tauri.conf.json').write_text('{"version":"1.0.0"}')
        with self.assertRaisesRegex(ValueError, 'disagree'):
            metadata.check(self.root)

    def test_duplicate_json_and_conflicting_notes_refuse(self):
        (self.root / 'package.json').write_text('{"version":"0.1.0","version":"1.0.0"}')
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            metadata.check(self.root)

    def test_exact_source_requires_clean_pinned_canonical_remote_and_merged_commit(self):
        sha = 'a' * 40
        responses = {
            'rev-parse': sha,
            'status': '',
            'remote': 'git@github.com:' + metadata.REPOSITORY + '.git',
        }
        with (
            patch(
                'release_metadata.git', side_effect=lambda root, command, *args: responses[command]
            ),
            patch('release_metadata.subprocess.run') as ancestry,
        ):
            with self.assertRaises(ValueError):
                metadata.exact_source(self.root, 'main', metadata.REPOSITORY)
            with self.assertRaises(ValueError):
                metadata.exact_source(self.root, sha, 'other/repo')
            responses['status'] = '?? unreviewed.py'
            with self.assertRaisesRegex(ValueError, 'clean'):
                metadata.exact_source(self.root, sha, metadata.REPOSITORY)
            responses['status'] = ''
            responses['remote'] = 'https://github.com/other/repo'
            with self.assertRaisesRegex(ValueError, 'remote'):
                metadata.exact_source(self.root, sha, metadata.REPOSITORY)
            responses['remote'] = 'git@github.com:' + metadata.REPOSITORY + '.git'
            metadata.prepare(self.root, '0.2.0', 'fixture')
            self.assertEqual(metadata.exact_source(self.root, sha, metadata.REPOSITORY)[0], '0.2.0')
            ancestry.assert_called_once()


# macOS DMG/.app payload (modes, xattrs, hdiutil/ditto/lipo): macOS-only by
# nature. Windows installer payload counterparts live in windows_release_test.
@unittest.skipIf(
    sys.platform == 'win32',
    'macOS DMG/.app payload contract; Windows counterpart is windows_release_test',
)
class PayloadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.app = self.root / artifact.APP_NAME
        binary = self.app / 'Contents/MacOS/garmin-trainer-desktop'
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b' '.join(REQUIRED))
        binary.chmod(0o755)

    def tearDown(self):
        self.temp.cleanup()

    def test_hash_accepts_read_atime_but_refuses_content_or_inode_change(self):
        path = self.root / 'fresh.dmg'
        path.write_bytes(b'synthetic final image')
        os.utime(path, ns=(1, path.stat().st_mtime_ns))
        self.assertEqual(
            artifact.digest(path), __import__('hashlib').sha256(path.read_bytes()).hexdigest()
        )
        initial = path.stat()
        from types import SimpleNamespace

        changed = SimpleNamespace(
            **{
                name: getattr(initial, name)
                for name in (
                    'st_dev',
                    'st_ino',
                    'st_size',
                    'st_mode',
                    'st_nlink',
                    'st_uid',
                    'st_mtime_ns',
                    'st_ctime_ns',
                )
            }
        )
        changed.st_ino += 1
        with patch.object(artifact.os, 'fstat', return_value=changed):
            with self.assertRaisesRegex(ValueError, 'replaced'):
                artifact.digest(path)

    def test_complete_identity_binds_modes_xattrs_and_bytes(self):
        initial = artifact.tree_identity(self.app)
        binary = self.app / 'Contents/MacOS/garmin-trainer-desktop'
        binary.chmod(0o644)
        self.assertNotEqual(artifact.tree_identity(self.app), initial)
        binary.chmod(0o755)
        self.assertEqual(artifact.tree_identity(self.app), initial)
        if hasattr(os, 'setxattr'):
            os.setxattr(binary, 'user.release-test', b'synthetic')
        else:
            subprocess.run(
                ['/usr/bin/xattr', '-w', 'user.release-test', 'synthetic', str(binary)], check=True
            )
        self.assertNotEqual(artifact.tree_identity(self.app), initial)

    def test_payload_requires_runtime_notices_architecture_and_declared_signing(self):
        root = self.app / 'Contents/Resources/resources'
        for name in [
            'FIRST-PARTY-LICENSE.txt',
            'NODE-LICENSE.txt',
            'THIRD-PARTY-NOTICES.txt',
            'REDISTRIBUTION-REVIEW.txt',
            'redistribution/index.json',
            'redistribution/NOTICES.txt',
            'redistribution/sources/native-crates.tar.gz',
            'runtime/runtime.cjs',
            'runtime/scripts/chatgpt-oauth.mjs',
            'runtime/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
            'runtime/node_modules/@resvg/resvg-wasm/index_bg.wasm',
            'node',
        ]:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'synthetic bundled input')
        (root / 'node').chmod(0o755)
        (self.app / 'Contents/Info.plist').write_bytes(
            plistlib.dumps(
                {
                    'CFBundleIdentifier': 'com.codexa.garmin-trainer.desktop',
                    'CFBundleShortVersionString': '0.1.0',
                    'CFBundleVersion': '0.1.0',
                    'CFBundleExecutable': 'garmin-trainer-desktop',
                }
            )
        )

        def inspect(args, **kwargs):
            return subprocess.CompletedProcess(
                args, 0, b'arm64' if 'lipo' in args[0] else b'Signature=adhoc', b''
            )

        with (
            patch.object(artifact, 'provenance', return_value={'files': []}),
            patch.object(artifact, 'run', side_effect=inspect),
        ):
            self.assertTrue(artifact.payload_checks(self.app, '0.1.0'))
            with self.assertRaisesRegex(ValueError, 'version'):
                artifact.payload_checks(self.app, '1.0.0')
            for excluded, group in [
                ('@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.7.dylib', '@img'),
                ('sharp/package.json', 'sharp'),
                ('next/dist/compiled/@vercel/og/resvg.wasm', 'next/dist/compiled/@vercel/og'),
            ]:
                path = root / 'runtime/node_modules' / excluded
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b'unwanted')
                with (
                    self.subTest(excluded=excluded),
                    self.assertRaisesRegex(ValueError, 'Excluded runtime'),
                ):
                    artifact.payload_checks(self.app, '0.1.0')
                shutil.rmtree(root / 'runtime/node_modules' / group)
            self.assertTrue(artifact.payload_checks(self.app, '0.1.0'))
            for required in [
                'FIRST-PARTY-LICENSE.txt',
                'NODE-LICENSE.txt',
                'redistribution/index.json',
                'redistribution/NOTICES.txt',
                'redistribution/sources/native-crates.tar.gz',
                'runtime/node_modules/@resvg/resvg-wasm/index_bg.wasm',
            ]:
                path = root / required
                original = path.read_bytes()
                path.unlink()
                with self.subTest(required=required), self.assertRaises(FileNotFoundError):
                    artifact.payload_checks(self.app, '0.1.0')
                path.write_bytes(original)
            license_path = root / 'FIRST-PARTY-LICENSE.txt'
            license_text = license_path.read_bytes()
            license_path.write_bytes(b'')
            with self.assertRaisesRegex(ValueError, 'resource/notice missing'):
                artifact.payload_checks(self.app, '0.1.0')
            license_path.write_bytes(b'altered license')
            recorded = {
                'files': [
                    {
                        'path': 'FIRST-PARTY-LICENSE.txt',
                        'sha256': hashlib.sha256(license_text).hexdigest(),
                    }
                ]
            }
            with (
                patch.object(artifact, 'provenance', return_value=recorded),
                self.assertRaisesRegex(ValueError, 'provenance mismatch'),
            ):
                artifact.payload_checks(self.app, '0.1.0')
            license_path.write_bytes(license_text)
            with patch.object(
                artifact, 'run', return_value=subprocess.CompletedProcess([], 0, b'x86_64', b'')
            ):
                with self.assertRaisesRegex(ValueError, 'ARM64'):
                    artifact.payload_checks(self.app, '0.1.0')

            def certificate(args, **kwargs):
                return subprocess.CompletedProcess(
                    args,
                    0,
                    b'arm64' if 'lipo' in args[0] else b'Authority=Unexpected Developer ID',
                    b'',
                )

            with patch.object(artifact, 'run', side_effect=certificate):
                with self.assertRaisesRegex(ValueError, 'signing'):
                    artifact.payload_checks(self.app, '0.1.0')

    def test_private_sentinels_and_aliases_hardlinks_refuse(self):
        for name in [
            '.env.local',
            'settings-v3.json',
            'tokens.json',
            'test.sqlite-wal',
            '__pycache__',
        ]:
            path = self.app / name
            path.write_text('synthetic private sentinel')
            with self.subTest(name=name), self.assertRaises(ValueError):
                artifact.tree_identity(self.app)
            path.unlink()
        alias = self.app / 'alias'
        alias.symlink_to('/Applications')
        with self.assertRaises(ValueError):
            artifact.tree_identity(self.app)
        alias.unlink()
        os.link(self.app / 'Contents/MacOS/garmin-trainer-desktop', alias)
        with self.assertRaises(ValueError):
            artifact.tree_identity(self.app)

    def test_feature_candidate_handoff_keeps_original_admission_per_boot_and_final_recheck(self):
        verified, inventory, record = (
            {'native': 'original'},
            {'complete': 'inventory'},
            {'artifact': 'selected-DMG'},
        )
        recheck = Mock()

        @contextlib.contextmanager
        def preparation(*_args):
            yield verified, inventory

        @contextlib.contextmanager
        def transport(*args):
            self.assertEqual(args[:5], (self.root, self.app, 'source', verified, inventory))
            self.assertEqual(args[5], self.root / 'release.json')
            try:
                yield self.root / 'mounted' / artifact.APP_NAME, recheck, record
            finally:
                recheck()

        with (
            patch.object(artifact, 'ordinary_preparation', side_effect=preparation),
            patch.object(artifact, 'transported', side_effect=transport),
        ):
            with artifact.candidate_preparation(
                self.root, self.app, 'source', self.root, self.root / 'release.json'
            ) as selected:
                self.assertEqual(selected[0], self.root / 'mounted' / artifact.APP_NAME)
                self.assertEqual(selected[2:], (verified, inventory, record))
                selected[1]()  # First boot.
                selected[1]()  # Restart.
            self.assertEqual(recheck.call_count, 3)
        with (
            patch.object(artifact, 'ordinary_preparation', side_effect=preparation),
            patch.object(artifact, 'transported', side_effect=ValueError('transport refused')),
        ):
            with self.assertRaisesRegex(ValueError, 'transport refused'):
                with artifact.candidate_preparation(
                    self.root, self.app, 'source', self.root, self.root / 'release.json'
                ):
                    self.fail('No fallback to producer after selected transport refusal')
        with (
            patch.object(artifact, 'ordinary_preparation', side_effect=preparation),
            patch.object(artifact, 'verify_ordinary') as original,
        ):
            with artifact.candidate_preparation(
                self.root, self.app, 'source', self.root
            ) as selected:
                self.assertEqual(selected[0], self.app)
                self.assertIsNone(selected[4])
                selected[1]()
            self.assertEqual(original.call_count, 2)

    def fake_hdi(self, args, **kwargs):
        if args[1] == 'attach':
            mount = Path(args[args.index('-mountpoint') + 1])
            shutil.copytree(self.app, mount / artifact.APP_NAME)
            return subprocess.CompletedProcess(
                args, 0, plistlib.dumps({'system-entities': [{'mount-point': str(mount)}]}), b''
            )
        return subprocess.CompletedProcess(args, 0, b'', b'')

    def test_readonly_mount_settles_even_on_failed_consumer(self):
        with patch.object(artifact, 'run', side_effect=self.fake_hdi) as run:
            with self.assertRaisesRegex(ValueError, 'oracle'):
                with artifact.mounted(self.root / 'fixture.dmg', self.root) as payload:
                    self.assertEqual(
                        artifact.tree_identity(payload), artifact.tree_identity(self.app)
                    )
                    raise ValueError('oracle failure')
            self.assertEqual(run.call_args.args[0][1], 'detach')
            attach = run.call_args_list[0].args[0]
            self.assertTrue(
                all(flag in attach for flag in ['-readonly', '-nobrowse', '-noautoopen'])
            )
            self.assertEqual(
                json.loads(next(self.root.glob('mount-*.json')).read_text())['detach'], 'observed'
            )

    def test_attach_timeout_is_unknown_not_retried_or_blind_detached(self):
        with patch.object(
            artifact, 'run', side_effect=subprocess.TimeoutExpired('hdiutil', 120)
        ) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                with artifact.mounted(self.root / 'fixture.dmg', self.root):
                    self.fail('must not yield')
            self.assertEqual(run.call_count, 1)
            receipt = json.loads(next(self.root.glob('mount-*.json')).read_text())
            self.assertIn('unknown', receipt['attach'])
            self.assertEqual(receipt['detach'], 'not attempted')

    def test_transported_refuses_bad_record_and_rechecks_each_boot_and_settlement(self):
        record_path = self.root / 'release.json'
        record_path.write_text('{"artifact":{"name":"../escape.dmg"}}')
        with self.assertRaisesRegex(ValueError, 'Unsafe'):
            with artifact.transported(
                self.root, self.app, 'source', {}, {}, record_path, self.root
            ):
                self.fail('must not yield')
        dmg = self.root / 'fixture.dmg'
        dmg.write_bytes(b'final image')
        record = {'artifact': {'name': dmg.name, 'sha256': artifact.digest(dmg)}}
        record_path.write_text(json.dumps(record))

        @contextlib.contextmanager
        def image(*args):
            yield self.app, record

        with (
            patch.object(artifact, 'verified_image', image),
            patch.object(artifact, 'verify_ordinary') as verify,
        ):
            with artifact.transported(
                self.root, self.app, 'source', {}, {}, record_path, self.root
            ) as (_, verify_current, _):
                verify_current()
                self.assertEqual(verify.call_count, 2)
            self.assertEqual(verify.call_count, 3)
            with self.assertRaisesRegex(ValueError, 'changed'):
                with artifact.transported(
                    self.root, self.app, 'source', {}, {}, record_path, self.root
                ):
                    dmg.write_bytes(b'corrupted image')

    def test_final_image_matches_metadata_and_refuses_corruption(self):
        dmg = self.root / 'fixture.dmg'
        dmg.write_bytes(b'final image')
        expected = artifact.tree_identity(self.app)
        record = {'synthetic': 'public record'}

        @contextlib.contextmanager
        def mounted(*args):
            yield self.app

        with (
            patch.object(artifact, 'verify_ordinary'),
            patch.object(artifact, 'check', return_value=('0.1.0', 'notes')),
            patch.object(artifact, 'run'),
            patch.object(artifact, 'payload_checks', return_value=expected),
            patch.object(artifact, 'mounted', mounted),
            patch.object(artifact, 'record_for', return_value=record),
        ):
            with artifact.verified_image(
                self.root, self.app, 'source', {}, {}, dmg, self.root, record
            ) as (_, observed):
                self.assertEqual(observed, record)
            with self.assertRaisesRegex(ValueError, 'record'):
                with artifact.verified_image(
                    self.root, self.app, 'source', {}, {}, dmg, self.root, {'stale': True}
                ):
                    self.fail('stale record must refuse')
            with self.assertRaisesRegex(ValueError, 'DMG changed'):
                with artifact.verified_image(
                    self.root, self.app, 'source', {}, {}, dmg, self.root, record
                ):
                    dmg.write_bytes(b'changed image')
        with (
            patch.object(artifact, 'verify_ordinary'),
            patch.object(artifact, 'check', return_value=('0.1.0', 'notes')),
            patch.object(artifact, 'run'),
            patch.object(artifact, 'payload_checks', side_effect=[expected, {}]),
            patch.object(artifact, 'mounted', mounted),
        ):
            with self.assertRaisesRegex(ValueError, 'payload differs'):
                with artifact.verified_image(self.root, self.app, 'source', {}, {}, dmg, self.root):
                    self.fail('payload mutation must refuse')

    def test_package_creates_once_without_build_install_or_overwrite(self):
        node = self.app / 'Contents/Resources/resources/node'
        node.parent.mkdir(parents=True, exist_ok=True)
        node.write_bytes(b'bundled node')

        def commands(args, **kwargs):
            if args[0] == '/usr/bin/ditto':
                shutil.copytree(args[-2], args[-1])
            elif args[1] == 'create':
                with Path(args[-1]).open('xb') as stream:
                    stream.write(b'final image')

        @contextlib.contextmanager
        def image(*args):
            yield self.app, {'artifact': {'sha256': 'a' * 64}}

        with (
            patch.object(artifact.platform, 'system', return_value='Darwin'),
            patch.object(artifact.platform, 'machine', return_value='arm64'),
            patch.object(artifact, 'check', return_value=('0.1.0', 'notes')),
            patch.object(artifact, 'verify_ordinary'),
            patch.object(artifact, 'payload_checks', return_value=artifact.tree_identity(self.app)),
            patch.object(artifact, 'run', side_effect=commands) as run,
            patch.object(artifact, 'verified_image', image),
        ):
            record = artifact.package(self.root, self.app, 'source', {}, {}, self.root)
            self.assertTrue(record.is_file())
            self.assertTrue(next(record.parent.glob('*.sha256')).is_file())
            report = json.loads((record.parent / 'size-report.json').read_text())
            self.assertEqual(report['dmgBytes'], len(b'final image'))
            self.assertEqual(report['dmgBudgetBytes'], artifact.DMG_BUDGET_BYTES)
            self.assertEqual(
                report['appBytes'],
                sum(p.stat().st_size for p in self.app.rglob('*') if p.is_file()),
            )
            self.assertEqual(set(report['groups']), {'node', 'runtime', 'next', 'redistribution'})
            self.assertEqual(
                report['groups']['node'],
                (self.app / 'Contents/Resources/resources/node').stat().st_size,
            )
            self.assertEqual(run.call_count, 2)
            creation = run.call_args.args[0]
            self.assertEqual(creation[1], 'create')
            self.assertNotIn('-ov', creation)
            self.assertFalse(
                any(
                    'build' in str(arg) or 'install' in str(arg)
                    for call in run.call_args_list
                    for arg in call.args[0]
                )
            )

    def test_package_refuses_over_budget_image_before_any_record(self):
        def commands(args, **kwargs):
            if args[0] == '/usr/bin/ditto':
                shutil.copytree(args[-2], args[-1])
            elif args[1] == 'create':
                with Path(args[-1]).open('xb') as stream:
                    stream.write(b'x' * 11)

        @contextlib.contextmanager
        def image(*args):
            yield self.app, {'artifact': {'sha256': 'a' * 64}}

        with (
            patch.object(artifact.platform, 'system', return_value='Darwin'),
            patch.object(artifact.platform, 'machine', return_value='arm64'),
            patch.object(artifact, 'check', return_value=('0.1.0', 'notes')),
            patch.object(artifact, 'verify_ordinary'),
            patch.object(artifact, 'payload_checks', return_value=artifact.tree_identity(self.app)),
            patch.object(artifact, 'run', side_effect=commands),
            patch.object(artifact, 'verified_image', image),
            patch.object(artifact, 'DMG_BUDGET_BYTES', 10),
        ):
            with self.assertRaisesRegex(ValueError, 'size budget'):
                artifact.package(self.root, self.app, 'source', {}, {}, self.root)
        workspace = next(self.root.glob('release-*'))
        self.assertFalse((workspace / 'release.json').exists())
        self.assertEqual(json.loads((workspace / 'size-report.json').read_text())['dmgBytes'], 11)

    def test_macos_copy_preserves_xattrs_before_enrollment_sealing(self):
        import smoke_resources

        destination = self.root / 'copy.app'

        def copy(args, **kwargs):
            shutil.copytree(args[-2], args[-1], dirs_exist_ok=True)
            Path(args[-1]).chmod(0o700)  # Actual ditto retains an existing destination's root mode.

        with patch('smoke_resources.subprocess.run', side_effect=copy) as run:
            smoke_resources.copy_tree(self.app, destination, macos_metadata=True)
        self.assertEqual(artifact.tree_identity(destination), artifact.tree_identity(self.app))
        self.assertEqual(run.call_args.args[0][:3], ['/usr/bin/ditto', '--rsrc', '--extattr'])
        with self.assertRaises(FileExistsError):
            smoke_resources.copy_tree(self.app, destination, macos_metadata=True)

    def test_packaging_refuses_existing_workspace_without_changing_it(self):
        workspace = self.root / 'release-fixed'
        workspace.mkdir()
        sentinel = workspace / 'keep'
        sentinel.write_text('do not replace')
        with (
            patch.object(artifact.platform, 'system', return_value='Darwin'),
            patch.object(artifact.platform, 'machine', return_value='arm64'),
            patch.object(artifact, 'check', return_value=('0.1.0', 'notes')),
            patch.object(artifact.uuid, 'uuid4', return_value='fixed'),
        ):
            with self.assertRaises(FileExistsError):
                artifact.package(self.root, self.app, 'source', {}, {}, self.root)
        self.assertEqual(sentinel.read_text(), 'do not replace')


class FakeGitHub:
    def __init__(self):
        self.tag = self.release = None
        self.assets = []
        self.effects = []
        self.reads = []
        self.fail_after = None
        self.bad_digest = False
        self.fallbacks = 0

    def download_hash(self, endpoint, size):
        self.fallbacks += 1
        return self.assets[0]['expectedHash']

    def api(self, endpoint, method='GET', data=None, *, asset=None):
        if method == 'GET':
            self.reads.append(endpoint)
            if '/git/ref/' in endpoint:
                return copy.deepcopy(self.tag)
            if endpoint.endswith('/releases/latest'):
                return copy.deepcopy(self.release)
            if '/assets?' in endpoint:
                return copy.deepcopy(self.assets)
            if endpoint.endswith('/releases?per_page=100'):
                return [copy.deepcopy(self.release)] if self.release else []
            if '/releases/tags/' in endpoint:
                return (
                    None
                    if self.release and self.release.get('draft')
                    else copy.deepcopy(self.release)
                )
            if self.release and endpoint.endswith('/releases/' + str(self.release['id'])):
                return copy.deepcopy(self.release)
            raise AssertionError('Unexpected read endpoint: ' + endpoint)
        self.effects.append((endpoint, method))
        if '/git/refs' in endpoint:
            self.tag = {'object': {'type': 'commit', 'sha': data['sha']}}
        elif asset:
            self.assets.append(
                {
                    'id': len(self.assets) + 1,
                    'name': asset.name,
                    'size': asset.stat().st_size,
                    'state': 'uploaded',
                    'digest': 'sha256:' + ('0' * 64 if self.bad_digest else artifact.digest(asset)),
                    'expectedHash': artifact.digest(asset),
                }
            )
        elif method == 'POST':
            self.release = {**data, 'id': 42}
        else:
            self.release.update(data)
        if self.fail_after == len(self.effects):
            raise TimeoutError('response lost after effect')
        return {'id': 42}


class RemoteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.dmg = self.root / 'fixture.dmg'
        self.dmg.write_bytes(b'verified final DMG bytes')
        self.record = {
            'repository': metadata.REPOSITORY,
            'sourceDirty': False,
            'commit': 'a' * 40,
            'version': '1.2.3',
            'tag': 'v1.2.3',
            'signing': artifact.SIGNING,
            'artifact': {
                'name': self.dmg.name,
                'size': self.dmg.stat().st_size,
                'sha256': artifact.digest(self.dmg),
            },
        }
        self.record_path = self.root / 'release.json'
        self.record_path.write_text(json.dumps(self.record))
        (self.root / (self.dmg.name + '.sha256')).write_text(
            self.record['artifact']['sha256'] + '  ' + self.dmg.name + '\n'
        )
        self.assets = assets_for(self.record_path, self.record)
        self.gh = FakeGitHub()
        self.operation = Release(
            self.gh, self.record, 'reviewed public notes', self.assets, False, True
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_build_preflight_is_readonly_and_refuses_conflicts_or_rebuild_recovery(self):
        build_preflight(self.gh, self.record['commit'], self.record['version'])
        self.assertEqual(self.gh.effects, [])
        self.gh.tag = {'object': {'type': 'commit', 'sha': 'b' * 40}}
        with self.assertRaisesRegex(ValueError, 'tag conflicts'):
            build_preflight(self.gh, self.record['commit'], self.record['version'])
        self.gh.tag = None
        self.operation.act('draft', execute=True)
        with self.assertRaisesRegex(ValueError, 'never rebuild'):
            build_preflight(self.gh, self.record['commit'], self.record['version'])
        self.assertEqual(len(self.gh.effects), 5)
        self.assertIn('repos/' + metadata.REPOSITORY + '/releases/42', self.gh.reads)

    def test_hidden_draft_by_id_resumes_without_another_creation(self):
        self.operation.act('draft', execute=True)
        self.assertIsNone(
            self.gh.api(self.operation.prefix + '/releases/tags/' + self.record['tag'])
        )
        self.operation.act('draft', execute=True)
        self.assertEqual(len(self.gh.effects), 5)
        self.assertEqual(self.operation.act('status')['release']['id'], 42)
        self.assertIn(self.operation.prefix + '/releases?per_page=100', self.gh.reads)
        self.assertIn(self.operation.prefix + '/releases/42', self.gh.reads)

    def test_release_lookup_refuses_ambiguous_unbounded_or_conflicting_lists(self):
        draft = {'id': 42, 'tag_name': self.record['tag'], 'draft': True}
        for listing in [
            None,
            {},
            [None],
            [draft] * 100,
            [draft, draft],
            [{**draft, 'draft': False}],
            [{**draft, 'id': True}],
            [{**draft, 'id': 0}],
            [{**draft, 'id': '../other'}],
        ]:
            with self.subTest(listing=listing):
                github = Mock()
                github.api.side_effect = [None, listing]
                with self.assertRaises(ValueError):
                    release_for_tag(github, self.operation.prefix, self.record['tag'])
                self.assertEqual(github.api.call_count, 2)

    def test_release_lookup_refuses_changed_or_unavailable_exact_draft(self):
        draft = {'id': 42, 'tag_name': self.record['tag'], 'draft': True}
        for observed in [
            None,
            {**draft, 'id': 43},
            {**draft, 'tag_name': 'other'},
            {**draft, 'draft': False},
        ]:
            github = Mock()
            github.api.side_effect = [None, [draft], observed]
            with (
                self.subTest(observed=observed),
                self.assertRaisesRegex(ValueError, 'changed/unavailable'),
            ):
                release_for_tag(github, self.operation.prefix, self.record['tag'])
            self.assertEqual(github.api.call_args.args[0], self.operation.prefix + '/releases/42')
        github = Mock()
        github.api.side_effect = [None, [{**draft, 'id': 1}], {**draft, 'id': True}]
        with self.assertRaisesRegex(ValueError, 'changed/unavailable'):
            release_for_tag(github, self.operation.prefix, self.record['tag'])

    def test_release_lookup_never_masks_transport_refusal_and_keeps_published_route(self):
        github = Mock()
        github.api.side_effect = RuntimeError('provider refused')
        with self.assertRaisesRegex(RuntimeError, 'provider refused'):
            release_for_tag(github, self.operation.prefix, self.record['tag'])
        self.assertEqual(github.api.call_count, 1)
        github = Mock()
        github.api.return_value = {'id': 42, 'draft': False}
        self.assertEqual(
            release_for_tag(github, self.operation.prefix, self.record['tag'])['id'], 42
        )
        self.assertEqual(github.api.call_count, 1)
        github = Mock()
        github.api.return_value = []
        with self.assertRaisesRegex(ValueError, 'malformed'):
            release_for_tag(github, self.operation.prefix, self.record['tag'])
        self.assertEqual(github.api.call_count, 1)

    def test_default_dry_runs_and_status_have_zero_mutations(self):
        for action in ['status', 'draft', 'publish']:
            self.assertFalse(self.operation.act(action)['executed'])
        self.assertEqual(self.gh.effects, [])

    def test_draft_upload_and_separate_publish_same_bytes_idempotent(self):
        self.assertTrue(self.operation.act('draft', execute=True)['draft'])
        self.assertTrue(self.gh.release['draft'])
        self.assertEqual(len(self.gh.effects), 5)
        self.operation.act('draft', execute=True)
        self.assertEqual(len(self.gh.effects), 5)
        self.assertTrue(self.operation.act('publish', execute=True)['published'])
        self.assertFalse(self.gh.release['draft'])
        self.assertEqual(len(self.gh.effects), 6)
        self.assertTrue(self.operation.act('publish', execute=True)['alreadyPublished'])

    def test_every_interruption_is_reconciled_readonly_no_retry(self):
        for step in range(1, 7):
            with self.subTest(step=step):
                self.gh = FakeGitHub()
                operation = Release(
                    self.gh, self.record, 'reviewed public notes', self.assets, False, True
                )
                self.gh.fail_after = step
                with self.assertRaises(TimeoutError):
                    operation.act('draft', execute=True)
                    operation.act('publish', execute=True)
                self.assertEqual(len(self.gh.effects), step)
                operation.act('status')
                self.assertEqual(len(self.gh.effects), step)

    def test_conflicting_tag_body_assets_digest_and_channel_refuse(self):
        self.gh.tag = {'object': {'type': 'commit', 'sha': 'b' * 40}}
        with self.assertRaisesRegex(ValueError, 'tag conflicts'):
            self.operation.act('draft', execute=True)
        self.assertEqual(self.gh.effects, [])
        self.gh.tag = None
        self.operation.act('draft', execute=True)
        self.gh.assets[0]['digest'] = 'sha256:' + '0' * 64
        with self.assertRaisesRegex(ValueError, 'digest'):
            self.operation.act('publish', execute=True)
        self.gh.assets[0]['digest'] = None
        self.operation.act('status')
        self.assertEqual(self.gh.fallbacks, 1)
        self.gh.release['body'] = 'unexpected notes'
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.operation.act('draft', execute=True)
        with self.assertRaises(ValueError):
            Release(self.gh, self.record, '', self.assets, True, True)

    def test_publication_requires_complete_draft_and_local_assets_unchanged(self):
        with self.assertRaisesRegex(ValueError, 'complete'):
            self.operation.act('publish', execute=True)
        self.assertEqual(self.gh.effects, [])
        self.operation.act('draft', execute=True)
        self.dmg.write_bytes(b'changed after verification')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.operation.act('publish', execute=True)
        self.assertEqual(len(self.gh.effects), 5)

    def test_unexpected_duplicate_partial_assets_and_corrupt_fallback_refuse(self):
        self.operation.act('draft', execute=True)
        saved = copy.deepcopy(self.gh.assets)
        for mutate in [
            lambda: self.gh.assets.append(copy.deepcopy(self.gh.assets[0])),
            lambda: self.gh.assets[0].update(name='private-unexpected.log'),
            lambda: self.gh.assets[0].update(state='starter'),
            lambda: self.gh.assets[0].update(digest=None, expectedHash='0' * 64),
        ]:
            self.gh.assets = copy.deepcopy(saved)
            mutate()
            with self.assertRaises(ValueError):
                self.operation.act('publish', execute=True)
            self.assertEqual(len(self.gh.effects), 5)

    def test_download_hash_is_streamed_bounded_and_nonmutating(self):
        spawn = subprocess.Popen
        import sys

        with tempfile.TemporaryFile(mode='w+') as journal:
            github = GitHub(journal)
            for content, size, valid in [
                ('abc', 3, True),
                ('too-long', 2, False),
                ('short', 8, False),
            ]:
                with patch(
                    'release_remote.subprocess.Popen',
                    side_effect=lambda *args, **kwargs: spawn(
                        [
                            sys.executable,
                            '-c',
                            'import sys; sys.stdout.write(' + repr(content) + ')',
                        ],
                        **kwargs,
                    ),
                ):
                    if valid:
                        self.assertEqual(
                            github.download_hash('read-only-endpoint', size),
                            __import__('hashlib').sha256(content.encode()).hexdigest(),
                        )
                    else:
                        with self.assertRaises(ValueError):
                            github.download_hash('read-only-endpoint', size)

    def test_transport_journals_unknown_effect_and_never_retries(self):
        with tempfile.TemporaryFile(mode='w+') as journal:
            github = GitHub(journal)
            with patch(
                'release_remote.subprocess.run', side_effect=subprocess.TimeoutExpired('gh', 180)
            ) as run:
                with self.assertRaises(subprocess.TimeoutExpired):
                    github.api('repos/test/test/releases', 'POST', {'draft': True})
                self.assertEqual(run.call_count, 1)
            journal.seek(0)
            entries = [json.loads(line) for line in journal]
            self.assertEqual(len(entries), 2)
            self.assertIn('unknown', entries[0]['outcome'])
            self.assertIn('unknown', entries[1]['outcome'])


class TimingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()

    def tearDown(self):
        self.temp.cleanup()

    def saved(self):
        return json.loads(next(self.root.glob('release-timing-*.json')).read_text())

    def test_records_nested_stage_identity_durations_and_references_without_thresholds(self):
        with contextlib.redirect_stdout(io.StringIO()) as output:
            with timing.recording('verify', version='0.1.2', commit=None):
                timing.attach(self.root)
                timing.reference('remote-journal', 'release-remote-fixture.jsonl')
                with timing.stage('outer'):
                    with timing.stage('inner'):
                        pass
                timing.correlate(dmgSha256='a' * 64)
        value = self.saved()
        self.assertEqual(
            [(entry['name'], entry['parent'], entry['outcome']) for entry in value['stages']],
            [('outer', None, 'completed'), ('inner', 'outer', 'completed')],
        )
        for entry in [value, *value['stages']]:
            self.assertGreaterEqual(entry['elapsedSeconds'], 0)
            self.assertTrue(
                entry['startedAt'].endswith('+00:00') and entry['endedAt'].endswith('+00:00')
            )
        self.assertEqual(value['outcome'], 'completed')
        self.assertEqual(value['correlation'], {'version': '0.1.2', 'dmgSha256': 'a' * 64})
        self.assertEqual(
            value['references'],
            [{'kind': 'remote-journal', 'name': 'release-remote-fixture.jsonl'}],
        )
        self.assertNotIn('approved', json.dumps(value).replace('not approval', ''))
        self.assertEqual(json.loads(output.getvalue())['outcome'], 'completed')
        if sys.platform != 'win32':  # POSIX mode bits; Windows privacy is ACL-based.
            self.assertEqual(
                next(self.root.glob('release-timing-*.json')).stat().st_mode & 0o777, 0o600
            )
        self.assertEqual(list(self.root.glob('*.partial')), [])

    def test_failure_keeps_original_error_and_records_class_only(self):
        secret = str(self.root / 'private-token-path')
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(ValueError, 'private-token-path'):
                with timing.recording('package'):
                    timing.attach(self.root)
                    with timing.stage('package-staging'):
                        raise ValueError('owner refusal mentioning ' + secret)
        value = self.saved()
        self.assertEqual(
            (value['outcome'], value['error']), ('failed or interrupted', 'ValueError')
        )
        self.assertEqual(
            (value['stages'][0]['outcome'], value['stages'][0]['error']),
            ('failed or interrupted', 'ValueError'),
        )
        self.assertIsNotNone(value['stages'][0]['elapsedSeconds'])
        self.assertNotIn('private-token-path', json.dumps(value))
        self.assertNotIn(str(self.root), json.dumps(value))

    def test_interruption_and_hard_kill_state_are_incomplete_not_success_or_zero(self):
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(KeyboardInterrupt):
                with timing.recording('draft'):
                    timing.attach(self.root)
                    with timing.stage('remote-draft'):
                        # What a hard kill here would leave behind on disk.
                        during = self.saved()
                        raise KeyboardInterrupt()
        self.assertEqual(
            (during['outcome'], during['elapsedSeconds'], during['endedAt']),
            ('incomplete', None, None),
        )
        self.assertEqual(
            (during['stages'][0]['outcome'], during['stages'][0]['elapsedSeconds']),
            ('incomplete', None),
        )
        self.assertEqual(self.saved()['stages'][0]['error'], 'KeyboardInterrupt')

    def test_unavailable_evidence_never_masks_or_changes_owner_outcome(self):
        missing = self.root / 'absent'
        with (
            contextlib.redirect_stdout(io.StringIO()) as output,
            contextlib.redirect_stderr(io.StringIO()) as errors,
        ):
            with self.assertRaisesRegex(RuntimeError, 'original owner failure'):
                with timing.recording('verify'):
                    timing.attach(missing)
                    with timing.stage('image-attach'):
                        raise RuntimeError('original owner failure')
            with timing.recording('verify'):
                timing.attach(self.root)
                with patch.object(timing.os, 'replace', side_effect=OSError('disk')):
                    with timing.stage('still-runs'):
                        completed = True
        self.assertTrue(completed)
        self.assertEqual(output.getvalue(), '')
        self.assertIn('unavailable', errors.getvalue())
        self.assertNotIn(str(self.root), errors.getvalue())

    def test_stage_and_attach_are_inert_outside_a_recorded_release_invocation(self):
        with timing.stage('producer-verification'):
            timing.attach(self.root)
            timing.correlate(commit='c' * 40)
            timing.reference('remote-journal', 'name')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_safe_report_and_decorated_spans_preserve_owner_failure_without_private_data(self):
        @timing.stage('inventory-hash')
        def observed():
            raise ValueError('private owner diagnostics')

        with contextlib.redirect_stdout(io.StringIO()) as output:
            with self.assertRaisesRegex(ValueError, 'private owner diagnostics'):
                with timing.recording('windows-installed', report=True, private='never log'):
                    timing.reference('private-journal', str(self.root))
                    observed()
        report = json.loads(output.getvalue())['timingObservation']
        self.assertEqual(report['outcome'], 'failed or interrupted')
        self.assertEqual(report['stages'][0]['error'], 'ValueError')
        self.assertEqual(len(report['stages']), 1)
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn(str(self.root), output.getvalue())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_closed_timing_output_never_masks_owner_failure_or_prevents_owner_work(self):
        with patch('release_timing.print', side_effect=BrokenPipeError('closed'), create=True):
            with self.assertRaisesRegex(RuntimeError, 'original owner failure'):
                with timing.recording('windows-installed', report=True):
                    with timing.stage('final-preservation'):
                        raise RuntimeError('original owner failure')
            with timing.recording('ordinary-build', report=True):
                timing.attach(self.root / 'missing')
                owner_completed = True
        self.assertTrue(owner_completed)

    def test_no_scratch_actions_keep_output_and_write_no_timing(self):
        import release

        # main() deliberately tightens the process umask; keep that out of later tests.
        self.addCleanup(os.umask, os.umask(0o022))
        for arguments, expected in [
            (['release.py'], 'no release effects'),
            (['release.py', 'package'], 'local DMG only'),
        ]:
            with patch('sys.argv', arguments), contextlib.redirect_stdout(io.StringIO()) as output:
                release.main()
            lines = output.getvalue().splitlines()
            self.assertEqual(len(lines), 1)
            self.assertIn(expected, lines[0])
            self.assertNotIn('timing', lines[0])


class HandoffTests(unittest.TestCase):
    tearDown = RemoteTests.tearDown

    def setUp(self):
        RemoteTests.setUp(self)
        # The identity fields a real packaged record carries beside the remote fixture's subset.
        self.record.update(
            {
                'notesSha256': hashlib.sha256(b'reviewed public notes').hexdigest(),
                **{
                    name: character * 64
                    for name, character in [
                        ('originalSource', 'b'),
                        ('buildSource', 'c'),
                        ('buildContext', 'd'),
                        ('inventory', 'e'),
                        ('payloadIdentity', 'f'),
                    ]
                },
            }
        )

    def test_selected_tuple_binds_exact_source_body_channel_and_three_assets_without_approval(self):
        value = self.operation.selected_tuple()
        self.assertEqual(
            (value['repository'], value['version'], value['tag'], value['commit']),
            (
                self.record['repository'],
                self.record['version'],
                self.record['tag'],
                self.record['commit'],
            ),
        )
        self.assertEqual(
            value['bodySha256'], hashlib.sha256(self.operation.body.encode()).hexdigest()
        )
        self.assertEqual(value['notesSha256'], self.record['notesSha256'])
        self.assertEqual((value['prerelease'], value['latest']), (False, True))
        self.assertEqual(
            [(asset['name'], asset['size'], asset['sha256']) for asset in value['assets']],
            sorted((name, asset['size'], asset['sha256']) for name, asset in self.assets.items()),
        )
        self.assertEqual(len(value['assets']), 3)
        self.assertIn('none recorded', value['approval'])
        self.assertNotIn(str(self.root), json.dumps(value))
        self.assertEqual(self.gh.effects, [])

    def test_selected_tuple_changes_with_notes_or_channel_and_is_never_an_input(self):
        other = Release(self.gh, self.record, 'different public notes', self.assets, False, False)
        self.assertNotEqual(
            other.selected_tuple()['bodySha256'], self.operation.selected_tuple()['bodySha256']
        )
        self.assertFalse(other.selected_tuple()['latest'])
        # A stale summary cannot stand in for qualification: observation still decides.
        self.operation.act('draft', execute=True)
        self.gh.assets[0]['digest'] = 'sha256:' + '0' * 64
        self.operation.selected_tuple()
        with self.assertRaisesRegex(ValueError, 'digest differs'):
            self.operation.act('publish', execute=True)

    def test_journal_entries_carry_correlation_time_and_request_duration_only(self):
        with tempfile.TemporaryFile(mode='w+') as journal:
            github = GitHub(journal)
            with patch(
                'release_remote.subprocess.run',
                return_value=Mock(returncode=0, stdout=b'{"id": 7}', stderr=b''),
            ):
                github.api('repos/test/test/releases', 'POST', {'draft': True})
            journal.seek(0)
            entries = [json.loads(line) for line in journal]
        self.assertEqual(
            [entry['outcome'] for entry in entries], ['unknown until reconciled', 'observed']
        )
        self.assertTrue(all(entry['at'].endswith('+00:00') for entry in entries))
        self.assertNotIn('elapsedSeconds', entries[0])
        self.assertGreaterEqual(entries[1]['elapsedSeconds'], 0)
        self.assertEqual(set(entries[1]), {'at', 'effect', 'elapsedSeconds', 'id', 'outcome'})


if __name__ == '__main__':
    unittest.main()
