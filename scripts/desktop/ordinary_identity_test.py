"""Real classifier/context/producer/consumer contracts; no app build or provider calls."""

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
from unittest.mock import patch

import ordinary_identity as identity
from release_smoke import audit, REQUIRED


class NodeVersionTests(unittest.TestCase):
    def test_requires_the_bundled_node_major_and_explains_how_to_switch(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        repo = Path(temporary.name)
        inputs = repo / 'runtime-inputs.json'
        required = '25.8.7'
        inputs.write_text(json.dumps({'nodeVersion': required}), encoding='utf-8')
        for found, accepted in (
            (f'v{required}', True),
            ('v25.9.0', True),
            ('v22.23.4', False),
            ('v26.0.0', False),
            ('v25.0.0-rc.1', False),
            ('unavailable', False),
        ):
            with (
                self.subTest(found=found),
                patch.object(identity.platform_target, 'INPUTS', inputs),
                patch.object(identity.subprocess, 'check_output') as probe,
            ):
                if found == 'unavailable':
                    probe.side_effect = FileNotFoundError('node')
                else:
                    probe.return_value = f'{found}\n'.encode()
                if accepted:
                    identity.check_node_version(repo)
                else:
                    with self.assertRaises(SystemExit) as error:
                        identity.check_node_version(repo)
                    message = str(error.exception)
                    for hint in (found, f'nvm use {required}', 'npm ci', 'npm run desktop:build'):
                        self.assertIn(hint, message)
                self.assertEqual(probe.call_args.args[0], ['node', '--version'])
                self.assertEqual(probe.call_args.kwargs['cwd'], repo)


class RustVersionTests(unittest.TestCase):
    def test_accepts_the_pinned_release_and_refuses_other_releases(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        repo = Path(temporary.name)
        required = '9.8.7'
        (repo / 'rust-toolchain.toml').write_text(
            f'[toolchain]\nchannel = "{required}"\n', encoding='utf-8'
        )
        for found in (required, '0.0.0', f'{required}-nightly'):
            with (
                self.subTest(found=found),
                patch.dict(os.environ, {'RUSTC': 'configured-rustc'}, clear=True),
                patch.object(
                    identity.subprocess,
                    'check_output',
                    return_value=f'rustc {found} (hash)\n'.encode(),
                ) as probe,
            ):
                if found == required:
                    identity.check_rust_version(repo)
                else:
                    with self.assertRaises(SystemExit) as error:
                        identity.check_rust_version(repo)
                    message = str(error.exception)
                    self.assertIn(f'requires rustc {required}; found {found}.', message)
                    self.assertIn('RUSTUP_TOOLCHAIN', message)
                    self.assertIn('rust-toolchain.toml', message)
                    self.assertIn('  npm run desktop:build', message)
                self.assertEqual(probe.call_args.args[0], ['configured-rustc', '--version'])
                self.assertEqual(probe.call_args.kwargs['cwd'], repo / 'src-tauri')


class OrdinaryIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name).resolve()
        self.scratch = self.repo / 'evidence'
        self.scratch.mkdir(mode=0o700)
        self.bundle = (
            self.repo / 'src-tauri/target/aarch64-apple-darwin/release/bundle/macos' / 'Outbeat.app'
        )
        self.calls = []
        self.mutate_during_build = False
        subprocess.run(['git', 'init', '-q', str(self.repo)], check=True)
        (self.repo / '.gitignore').write_text(
            'node_modules/\ndist/\nevidence/\nsrc-tauri/target/\nsrc-tauri/resources/\n'
        )
        self.paths = sorted(identity.EXTERNAL) + [
            'scripts/desktop/ordinary_identity.py',
            'scripts/desktop/native_smoke.py',
            'scripts/desktop/assemble.mjs',
            'src-tauri/src/isolated_run.rs',
            'src-tauri/debug/smoke.js',
            'src-tauri/debug/capture-mask.js',
            'scripts/desktop/smoke_input.py',
            'scripts/desktop/chatgpt-oauth.mjs',
            'package-lock.json',
            'src-tauri/Cargo.lock',
            'next.config.ts',
        ]
        for name in self.paths:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('tracked fixture ' + name)
        subprocess.run(['git', '-C', str(self.repo), 'add', '.'], check=True)
        dependencies = self.repo / 'node_modules'
        dependencies.mkdir()
        (dependencies / '.package-lock.json').write_text('{}')
        (dependencies / 'installed.js').write_text('installed bytes')
        real_output = subprocess.check_output

        def output(command, **kwargs):
            if command[0] == 'git':
                return real_output(command, **kwargs)
            return b'controlled toolchain and SDK v1'

        self.addCleanup(patch.stopall)
        patch('smoke_build.subprocess.check_output', side_effect=output).start()
        patch('ordinary_identity.run_build', side_effect=self.command).start()
        patch('platform_target.host', return_value='macos-arm64').start()

    def command(self, command, **kwargs):
        self.calls.append(command)
        if command[0] == 'npm':
            current = identity.source_snapshot(self.repo)
            self.produced = {
                'version': 2,
                'sourceFingerprint': current['source'],
                'buildSourceFingerprint': current['buildSource'],
                'buildContext': identity.context_key(self.repo, current),
                'buildContextComponents': identity.context_identity(self.repo, current)[
                    'components'
                ],
                'files': [],
            }
        else:
            binary = self.bundle / 'Contents/MacOS/garmin-trainer-desktop'
            binary.parent.mkdir(parents=True, exist_ok=True)
            binary.write_bytes(b' '.join(REQUIRED))
            resources = self.bundle / 'Contents/Resources/resources'
            resources.mkdir(parents=True, exist_ok=True)
            (resources / 'provenance.json').write_text(json.dumps(self.produced))
            (resources / 'runtime').write_bytes(b'complete inventoried resource')
            if self.mutate_during_build:
                (self.repo / 'next.config.ts').write_text('concurrent change')

    def build(self):
        identity.build_ordinary(self.repo)
        return audit(self.bundle)

    def verify(self):
        source = identity.source_snapshot(self.repo)['source']
        return identity.verify_ordinary(self.repo, self.bundle, source, audit(self.bundle))

    def test_actual_external_mutation_hits_identical_bundle_without_any_build_requests(self):
        inventory = self.build()
        before = self.verify()
        for name in sorted(identity.EXTERNAL):
            (self.repo / name).write_text('reviewed corrected driver or documentation')
            current = self.verify()
            self.assertEqual(current['current']['buildSource'], before['current']['buildSource'])
            self.assertNotEqual(current['current']['source'], before['current']['source'])
            self.assertEqual(
                current['provenance']['sourceFingerprint'], before['current']['source']
            )
            self.assertEqual(audit(self.bundle), inventory)
        with identity.ordinary_preparation(
            self.repo, self.bundle, current['current']['source'], self.scratch
        ):
            pass
        self.assertEqual(
            self.calls,
            [
                ['npm', 'run', 'desktop:resources'],
                [
                    str(self.repo / 'node_modules/.bin/tauri'),
                    'build',
                    '--target',
                    'aarch64-apple-darwin',
                    '--bundles',
                    'app',
                    '--no-sign',
                    '--no-binary-patching',
                    '--ci',
                ],
            ],
        )
        report = json.loads(next(self.scratch.glob('ordinary-reuse-*.json')).read_text())
        self.assertEqual(report['decision'], 'hit')
        self.assertEqual(sum(report['stageRequests'].values()), 0)

    def test_fresh_process_readmits_original_bytes_without_environment_replay_or_build(self):
        self.build()
        before = audit(self.bundle)
        stamp = self.repo / 'dist' / identity.STAMP
        original_stamp = stamp.read_bytes()
        script = textwrap.dedent("""\
            import json, subprocess, sys
            from pathlib import Path
            from unittest.mock import patch
            import ordinary_identity as identity
            repo, bundle, scratch = map(Path, sys.argv[1:])
            real_output = subprocess.check_output
            def output(command, **kwargs):
                if command[0] == 'git':
                    return real_output(command, **kwargs)
                return b'controlled toolchain and SDK v1'
            with patch('smoke_build.subprocess.check_output', side_effect=output), \\
                 patch('ordinary_identity.run_build', side_effect=AssertionError('second build')):
                source = identity.source_snapshot(repo)['source']
                with identity.ordinary_preparation(repo, bundle, source, scratch) as (value, _):
                    print(json.dumps({'context': value['context'], 'inventory': value['inventory']}))
            """)
        for launch in ('first-shell', 'fresh-shell'):
            result = subprocess.run(
                [sys.executable, '-c', script, str(self.repo), str(self.bundle), str(self.scratch)],
                cwd=Path(identity.__file__).parent,
                env={**os.environ, 'SHLVL': '7', 'TERM': launch, 'PWD': launch},
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(json.loads(result.stdout)['context'], self.produced['buildContext'])
        self.assertEqual(audit(self.bundle), before)
        self.assertEqual(stamp.read_bytes(), original_stamp)
        self.assertEqual(len(self.calls), 2)
        reports = list(self.scratch.glob('ordinary-reuse-*.json'))
        self.assertEqual(len(reports), 2)
        for report in reports:
            value = json.loads(report.read_text())
            self.assertEqual(value['decision'], 'hit')
            self.assertEqual(sum(value['stageRequests'].values()), 0)

    def test_changed_context_diagnostics_and_legacy_exact_key_admission(self):
        self.build()
        with patch.dict(os.environ, {'RUSTFLAGS': 'private-value-not-for-diagnostics'}):
            with self.assertRaisesRegex(
                ValueError, r'mismatch: environment \(added: RUSTFLAGS\);'
            ) as error:
                self.verify()
            self.assertNotIn('private-value', str(error.exception))
        with patch('smoke_build.toolchain', return_value=[['synthetic-new-tool']]):
            with self.assertRaisesRegex(ValueError, 'mismatch: tools;'):
                self.verify()
        value = self.produced.copy()
        value.pop('buildContextComponents')
        self.assertIn('unknown', identity.context_difference(value, {'components': {}}))
        with patch('ordinary_identity.provenance', return_value=value):
            self.verify()
            with self.environment(npm_config_loglevel='silent'):
                with self.assertRaisesRegex(ValueError, 'mismatch: unknown') as error:
                    self.verify()
            self.assertNotIn('npm run smoke:ordinary', str(error.exception))
        self.assertEqual(len(self.calls), 2)

    def test_environment_difference_names_added_removed_and_changed_variables_only(self):

        def digest(value):
            return hashlib.sha256(value.encode()).hexdigest()

        original = {'KEPT': digest('same'), 'GONE': digest('old-secret'), 'EDIT': digest('before')}
        current = {
            'KEPT': digest('same'),
            'EDIT': digest('after-secret'),
            'NEW_B': digest('new-secret'),
            'NEW_A': digest('other-secret'),
        }
        components = {'environment': current, 'tools': 'same'}
        value = {'buildContextComponents': {'environment': original, 'tools': 'same'}}
        message = identity.context_difference(value, {'components': components})
        self.assertEqual(message, 'environment (added: NEW_A, NEW_B; removed: GONE; changed: EDIT)')
        for private in ['secret', 'before', 'after', 'same', 'old']:
            self.assertNotIn(private, message)
        for bad in ['not-a-map', {'X': 1}, None]:
            value['buildContextComponents']['environment'] = bad
            self.assertEqual(
                identity.context_difference(value, {'components': components}), 'environment'
            )
        value['buildContextComponents'] = {'environment': original, 'other': 'x'}
        self.assertIn('unknown', identity.context_difference(value, {'components': components}))

    @contextlib.contextmanager
    def environment(self, **changes):
        """Apply variable changes for one build or verification step; None removes a variable."""
        with patch.dict(os.environ):
            for name, value in changes.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
            yield

    def test_path_only_environment_difference_hints_matching_build_shell_without_rebuild(self):
        self.build()
        with self.environment(PATH=os.environ['PATH'] + os.pathsep + '/private-extra-bin'):
            with self.assertRaisesRegex(ValueError, r'environment \(changed: PATH \[') as error:
                self.verify()
        message = str(error.exception)
        self.assertIn('same shell context as the build', message)
        self.assertIn('PATH exports and shell nesting', message)
        self.assertIn('plain npm run smoke:ordinary', message)
        self.assertIn('on the existing build', message)
        self.assertNotIn('outside npm run', message)
        self.assertNotIn('npm_config_', message)
        self.assertNotIn('private-extra-bin', message)
        self.verify()
        self.assertEqual(len(self.calls), 2)

    def test_path_entry_differences_are_value_free_and_ignore_duplicates(self):
        a, b, c = ('/private-entry-a', '/private-entry-b', '/private-entry-c')
        existing = os.environ['PATH']
        count = len(set(existing.split(os.pathsep)))
        build_path = os.pathsep.join((a, b, existing))
        with self.environment(PATH=build_path):
            inventory = self.build()
            self.verify()
        for entries, size, detail in [
            ((c, a, b), 3, 'added at current positions 1'),
            ((b,), 1, 'removed from build positions 1'),
            ((b, a), 2, 'same entries, order changed'),
            ((c, b), 2, 'added at current positions 1; removed from build positions 1'),
        ]:
            with (
                self.subTest(detail=detail),
                self.environment(PATH=os.pathsep.join((*entries, existing))),
            ):
                with self.assertRaises(ValueError) as error:
                    self.verify()
                message = str(error.exception)
                self.assertIn(
                    f'changed: PATH [build entries: {count + 2}, current entries: {count + size}; '
                    + detail
                    + ']',
                    message,
                )
                self.assertNotIn('private-entry', message)
                self.assertNotRegex(message, r'[0-9a-f]{64}')
        with self.environment(PATH=os.pathsep.join((a, b, a, existing, b))):
            self.verify()
        self.assertEqual(audit(self.bundle), inventory)
        self.assertEqual(len(self.calls), 2)

    def test_private_path_detail_is_bound_to_each_build_and_not_packaged(self):
        sidecar = self.repo / 'dist' / identity.PATH_DETAIL
        digests = []
        for entry in ('/private-entry-a', '/private-entry-b'):
            digest = hashlib.sha256(entry.encode()).hexdigest()
            digests.append(digest)
            with self.environment(PATH=entry + os.pathsep + os.environ['PATH']):
                inventory = self.build()
            details = json.loads(sidecar.read_text())
            self.assertEqual(details['version'], 1)
            self.assertEqual(details['context'], self.produced['buildContext'])
            self.assertEqual(details['entries'][0], digest)
            self.assertNotIn(entry, sidecar.read_text())
            if os.name != 'nt':
                self.assertEqual(sidecar.stat().st_mode & 0o777, 0o600)
            self.assertFalse(any(identity.PATH_DETAIL in name for name in inventory))
            self.assertFalse(any(value in json.dumps(self.produced) for value in digests))

    def test_missing_invalid_or_aliased_path_detail_preserves_old_message(self):
        self.build()
        sidecar = self.repo / 'dist' / identity.PATH_DETAIL
        saved = sidecar.read_text()
        sidecar.unlink()
        other = self.repo / 'dist/other-path-detail.json'
        other.write_text(saved)

        def assert_fallback():
            self.verify()
            with self.environment(PATH='/private-entry' + os.pathsep + os.environ['PATH']):
                with self.assertRaisesRegex(ValueError, r'environment \(changed: PATH\)') as error:
                    self.verify()
            self.assertIn('same shell context', str(error.exception))
            self.assertNotIn('private-entry', str(error.exception))
            self.assertNotRegex(str(error.exception), r'[0-9a-f]{64}')

        assert_fallback()
        sidecar.symlink_to(other)
        assert_fallback()
        sidecar.unlink()
        sidecar.hardlink_to(other)
        assert_fallback()
        sidecar.unlink()
        for malformed in (
            '{',
            saved.replace(self.produced['buildContext'], '0' * 64),
            json.dumps({**json.loads(saved), 'entries': ['private-entry']}),
        ):
            sidecar.write_text(malformed)
            assert_fallback()
        sidecar.write_text(saved)
        open_nofollow = identity.platform_files.open_nofollow

        def unreadable(path, *args):
            if path == sidecar:
                raise PermissionError('unreadable sidecar')
            return open_nofollow(path, *args)

        with patch.object(identity.platform_files, 'open_nofollow', side_effect=unreadable):
            assert_fallback()

    def test_windows_path_name_is_matched_case_insensitively_for_detail(self):
        with patch.object(identity.platform_files, 'WINDOWS', True):
            self.assertEqual(
                identity.path_entry_hashes({'Path': '/private-entry'}),
                [hashlib.sha256(b'/private-entry').hexdigest()],
            )

    def test_npm_config_with_or_without_path_hints_plain_npm_run_without_rebuild(self):
        base = {'npm_config_cache': 'private-cache-value'}
        with self.environment(**base):
            self.build()
        path = os.environ['PATH'] + os.pathsep + '/private-extra-bin'
        changes = [
            ('removed: npm_config_cache', {'npm_config_cache': None}),
            ('added: npm_config_registry', {'npm_config_registry': 'https://private.example'}),
            ('removed: npm_config_cache; changed: PATH', {'npm_config_cache': None, 'PATH': path}),
        ]
        for label, change in changes:
            with self.subTest(label), self.environment(**{**base, **change}):
                with self.assertRaisesRegex(
                    ValueError,
                    'environment \\(' + re.escape(label) + (r' \[' if 'PATH' in change else r'\)'),
                ) as error:
                    self.verify()
                if 'PATH' in change:
                    self.assertIn('added at current positions', str(error.exception))
                self.assertIn('Only npm_config_* settings', str(error.exception))
                self.assertIn('plain npm run', str(error.exception))
                self.assertIn('npm run smoke:ordinary', str(error.exception))
                self.assertIn('not a rebuild', str(error.exception))
                self.assertNotIn('same shell context', str(error.exception))
                for private in ['private-cache-value', 'private-extra-bin', 'private.example']:
                    self.assertNotIn(private, str(error.exception))

    def test_mixed_or_other_context_differences_keep_the_plain_refusal(self):
        base = {'npm_config_cache': 'private-cache-value'}
        with self.environment(**base):
            self.build()
        with self.environment(npm_config_cache=None, RUSTFLAGS='private-value-not-for-diagnostics'):
            with self.assertRaisesRegex(
                ValueError, 'environment \\(added: RUSTFLAGS; removed: npm_config_cache\\)'
            ) as error:
                self.verify()
        self.assertNotIn('npm run smoke:ordinary', str(error.exception))
        self.assertNotIn('private-value', str(error.exception))
        with patch('smoke_build.toolchain', return_value=[['synthetic-new-tool']]):
            with self.environment(npm_config_registry='https://private.example'):
                with self.assertRaisesRegex(ValueError, 'mismatch: environment') as error:
                    self.verify()
        self.assertNotIn('npm run smoke:ordinary', str(error.exception))
        self.assertNotIn('private.example', str(error.exception))

    def test_default_included_dirty_deleted_unknown_renamed_and_untracked_inputs_refuse(self):
        self.build()
        for name in self.paths:
            if name in identity.EXTERNAL:
                continue
            path = self.repo / name
            original = path.read_bytes()
            for mutation in ['dirty', 'deleted']:
                with self.subTest(name=name, mutation=mutation):
                    if mutation == 'dirty':
                        path.write_bytes(b'changed runtime/config/helper')
                    else:
                        path.unlink()
                    with self.assertRaisesRegex(ValueError, 'inputs/context'):
                        self.verify()
                    path.write_bytes(original)
        for name in ['unknown.py', 'docs/new.md', 'scripts/desktop/ordinary_smoke_renamed.py']:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('new input is not exempt')
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
            path.unlink()
        path = self.repo / 'docs/dev-bridge.md'
        tracked = subprocess.check_output

        def without_doc(command, **kwargs):
            value = tracked(command, **kwargs)
            if command == ['git', 'ls-files', '-z', '--cached']:
                return value.replace(b'docs/dev-bridge.md\0', b'')
            return value

        with patch('ordinary_identity.subprocess.check_output', side_effect=without_doc):
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
        self.assertTrue(path.exists())

    def test_demo_prefixes_bind_driver_not_bundle_for_tracked_and_new_files(self):
        names = [
            'demo-fixtures/datasets/one/item.json',
            'demo-fixtures/scenes/new.json',
            'scripts/demo/runner.py',
        ]
        for name in names:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('reviewed demo input')
        subprocess.run(['git', 'add', '--', names[0], names[2]], cwd=self.repo, check=True)
        self.build()
        original = self.verify()['current']
        for name in names:
            (self.repo / name).write_text('new content')
            edited = self.verify()['current']
            self.assertNotEqual(edited['driver'], original['driver'])
            self.assertEqual(edited['buildSource'], original['buildSource'])
            (self.repo / name).unlink()
            self.assertEqual(self.verify()['current']['buildSource'], original['buildSource'])
        sibling = self.repo / 'scripts/demo-producer.py'
        sibling.write_text('not in an exempt directory')
        with self.assertRaisesRegex(ValueError, 'inputs/context'):
            self.verify()

    def test_capture_mask_change_invalidates_build_identity(self):
        self.build()
        (self.repo / 'src-tauri/debug/capture-mask.js').write_text('changed mask')
        with self.assertRaisesRegex(ValueError, 'inputs/context'):
            self.verify()

    def test_deletion_marker_bytes_and_file_mode_cannot_alias_build_inputs(self):
        path = self.repo / 'next.config.ts'
        path.write_bytes(b'<deleted>')
        present = identity.source_snapshot(self.repo)
        path.unlink()
        deleted = identity.source_snapshot(self.repo)
        self.assertNotEqual(present['buildSource'], deleted['buildSource'])
        path.write_bytes(b'<deleted>')
        before = identity.source_snapshot(self.repo)
        path.chmod(0o700)
        self.assertNotEqual(
            before['buildSource'], identity.source_snapshot(self.repo)['buildSource']
        )

    def test_installed_bytes_environment_classifier_tool_mode_and_lock_inode_invalidate(self):
        self.build()
        module = self.repo / 'node_modules/installed.js'
        module.write_text('same lock, changed installed code')
        with self.assertRaisesRegex(ValueError, 'inputs/context'):
            self.verify()
        module.write_text('installed bytes')
        with patch.dict(os.environ, {'RUSTFLAGS': 'different flags'}):
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
        with patch.object(identity, 'CLASSIFIER', {'version': 99, 'externalTrackedPaths': []}):
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
        with patch.object(identity, 'MODE', 'debug'):
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
        with patch('smoke_build.platform.machine', return_value='other-architecture'):
            with self.assertRaisesRegex(ValueError, 'inputs/context'):
                self.verify()
        lock = self.repo / 'dist/native-smoke.lock'
        lock.rename(lock.with_suffix('.retained'))
        with self.assertRaisesRegex(ValueError, 'inputs/context'):
            self.verify()

    def test_legacy_ambiguous_partial_and_inventory_corruption_never_get_relabelled(self):
        inventory = self.build()
        provenance = self.bundle / 'Contents/Resources/resources/provenance.json'
        original = provenance.read_bytes()
        for bad in ['{"version":1}', '{"version":2,"version":2}', '{}', '[]', 'null']:
            provenance.write_text(bad)
            with self.assertRaises(ValueError):
                self.verify()
            self.assertEqual(provenance.read_text(), bad)
        provenance.write_bytes(original)
        binary = self.bundle / 'Contents/MacOS/garmin-trainer-desktop'
        original_binary = binary.read_bytes()
        binary.write_bytes(original_binary + b'corrupt native')
        with self.assertRaisesRegex(ValueError, 'stamp|inventory'):
            self.verify()
        binary.write_bytes(original_binary)
        extra = self.bundle / 'Contents/extra'
        extra.write_text('unexpected resource')
        with self.assertRaisesRegex(ValueError, 'stamp|inventory'):
            self.verify()
        extra.unlink()
        resource = self.bundle / 'Contents/Resources/resources/runtime'
        resource.unlink()
        with self.assertRaisesRegex(ValueError, 'stamp|inventory'):
            self.verify()
        resource.write_bytes(b'complete inventoried resource')
        stamp = self.repo / 'dist' / identity.STAMP
        stamp.write_text('{partial')
        with self.assertRaises(ValueError):
            self.verify()
        self.assertEqual(audit(self.bundle), inventory)
        self.assertEqual(len(self.calls), 2)

    def test_partial_or_concurrently_changed_build_never_publishes_stamp(self):
        self.mutate_during_build = True
        stdout = io.StringIO()
        with (
            contextlib.redirect_stdout(stdout),
            self.assertRaisesRegex(ValueError, 'Inputs changed'),
        ):
            self.build()
        self.assertNotIn('pathEntryHashes', stdout.getvalue())
        self.assertFalse((self.repo / 'dist' / identity.PATH_DETAIL).exists())
        self.assertFalse((self.repo / 'dist' / identity.STAMP).exists())
        self.mutate_during_build = False
        with patch('ordinary_identity.run_build', side_effect=RuntimeError('partial build')):
            with self.assertRaisesRegex(RuntimeError, 'partial build'):
                self.build()
        self.assertFalse((self.repo / 'dist' / identity.STAMP).exists())

    def test_fresh_failed_oracle_is_truthful_on_hit_and_concurrent_driver_change_refuses(self):
        self.build()
        current = self.verify()
        with self.assertRaisesRegex(AssertionError, 'fresh corrected oracle'):
            with identity.ordinary_preparation(
                self.repo, self.bundle, current['current']['source'], self.scratch
            ):
                raise AssertionError('fresh corrected oracle failed')
        report = json.loads(next(self.scratch.glob('ordinary-reuse-*.json')).read_text())
        self.assertEqual(report['decision'], 'hit')
        self.assertEqual(report['freshScenarioOutcome'], 'failed or incomplete')
        with self.assertRaisesRegex(ValueError, 'driver/source changed'):
            with identity.ordinary_preparation(
                self.repo, self.bundle, current['current']['source'], self.scratch
            ):
                (self.repo / 'scripts/desktop/ordinary_smoke.py').write_text('changed during run')
        self.assertEqual(len(self.calls), 2)

    def test_aliases_replaced_worktree_and_lock_are_refused(self):
        self.build()
        alias = self.repo / 'alias.py'
        alias.symlink_to(self.repo / 'next.config.ts')
        with self.assertRaisesRegex(ValueError, 'aliases'):
            self.verify()
        alias.unlink()
        lock = self.repo / 'dist/native-smoke.lock'
        lock.unlink()
        lock.symlink_to(self.repo / 'next.config.ts')
        with self.assertRaises(OSError):
            self.verify()

    def test_ordinary_preparation_lock_serializes_competing_builds(self):
        entered, release = threading.Event(), threading.Event()
        original = self.command

        def command(args, **kwargs):
            if not entered.is_set():
                entered.set()
                self.assertTrue(release.wait(5))
            return original(args, **kwargs)

        errors = []

        def worker():
            try:
                self.build()
            except BaseException as error:
                errors.append(error)

        with patch('ordinary_identity.run_build', side_effect=command):
            first = threading.Thread(target=worker)
            second = threading.Thread(target=worker)
            first.start()
            self.assertTrue(entered.wait(5))
            second.start()
            time.sleep(0.02)
            self.assertFalse(self.calls)
            release.set()
            first.join(5)
            second.join(5)
        self.assertFalse(errors)
        self.assertEqual(len(self.calls), 4)


if __name__ == '__main__':
    unittest.main()
