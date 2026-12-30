"""Conservative ordinary build compatibility, separate from current scenario evidence.

Only the full locked build producer publishes a stamp. Consumers never rewrite a bundle.
Debug/probe callers retain unrestricted source identity and their own stamps.
"""

import contextlib
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import time
import tomllib
import uuid

import platform_files
import platform_target
from release_timing import stage
from smoke_build import build_inputs, preparation_lock

VERSION = 2
MODE = 'ordinary-release/v2'
NPM_LAUNCH_HINT = (
    '. Only npm_config_* settings (and possibly PATH) differ: start through plain npm run'
    ' with the matching entry (for the ordinary smoke, npm run smoke:ordinary -- ...)'
    ' on the existing build; this is not a rebuild.'
)
PATH_ONLY_HINT = (
    '. Only PATH differs: use the same shell context as the build, including PATH exports and'
    ' shell nesting, then rerun plain npm run smoke:ordinary -- ... on the existing build;'
    ' this is not a rebuild.'
)
EXTERNAL = frozenset(
    [
        'scripts/desktop/ordinary_smoke.py',
        'scripts/desktop/ordinary_smoke_test.py',
        'docs/dev-bridge.md',
    ]
)
EXTERNAL_PREFIXES = ('demo-fixtures/', 'scripts/demo/')
CLASSIFIER = {
    'version': 2,
    'externalTrackedPaths': sorted(EXTERNAL),
    'externalPrefixes': list(EXTERNAL_PREFIXES),
}
STAMP = 'ordinary-build-v2.json'
PATH_DETAIL = 'ordinary-build-path-v1.json'


STABLE = ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns')


def stable(info):
    return tuple(getattr(info, field) for field in STABLE)


def current_stat(path):
    """The object `path` names now. Windows path and handle stat APIs can report
    different fields, so compare handle stats of a fresh no-follow open."""
    if not platform_files.WINDOWS:
        return path.stat()
    fd = platform_files.open_nofollow(path, os.O_RDONLY)
    try:
        return os.fstat(fd)
    finally:
        os.close(fd)


@stage('source-snapshot')
def source_snapshot(repo):
    repo = Path(repo)
    if repo.resolve(strict=True) != repo:
        raise ValueError('Canonical source worktree required')
    tracked = set(
        subprocess.check_output(['git', 'ls-files', '-z', '--cached'], cwd=repo).split(b'\0')
    ) - {b''}
    names = set(
        subprocess.check_output(
            ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=repo
        ).split(b'\0')
    ) - {b''}
    full = hashlib.sha256()
    build = hashlib.sha256(json.dumps(CLASSIFIER, sort_keys=True).encode() + b'\0')
    driver = hashlib.sha256()
    for name in sorted(names):
        path = repo / os.fsdecode(name)
        if path.is_symlink() or path.resolve() != path:
            raise ValueError('Source aliases not supported')
        try:
            fd = platform_files.open_nofollow(path, os.O_RDONLY)
        except FileNotFoundError:
            data, mode = b'<deleted>', None
        else:
            with os.fdopen(fd, 'rb') as stream:
                before = os.fstat(stream.fileno())
                if not stat.S_ISREG(before.st_mode):
                    raise ValueError('Unexpected source object')
                data = stream.read()
                mode = stat.S_IMODE(before.st_mode)
                after = os.fstat(stream.fileno())
                current = current_stat(path)
                if (
                    stable(before) != stable(after)
                    or stable(current) != stable(after)
                    or current.st_mode != after.st_mode
                ):
                    changed = [
                        field
                        for field in STABLE
                        if getattr(current, field) != getattr(after, field)
                        or getattr(before, field) != getattr(after, field)
                    ]
                    raise ValueError(
                        'Source changed while hashing: '
                        + os.fsdecode(name)
                        + ' '
                        + ','.join(changed)
                    )
        full.update(name + b'\0' + data)
        label = os.fsdecode(name)
        external = (name in tracked and label in EXTERNAL) or label.startswith(EXTERNAL_PREFIXES)
        record = b'deleted\0' if mode is None else b'file\0' + str(mode).encode() + b'\0' + data
        (driver if external else build).update(name + b'\0' + record)
    return {
        'source': full.hexdigest(),
        'buildSource': build.hexdigest(),
        'driver': driver.hexdigest(),
    }


def inventory_hash(inventory):
    digest = hashlib.sha256()
    for path, content in sorted(inventory.items()):
        if any(char in path for char in '\x00\r\n'):
            raise ValueError('Unrepresentable inventory path')
        digest.update((path + '\x00' + content + '\n').encode())
    return digest.hexdigest()


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate provenance key refused')
        result[key] = value
    return result


def document(path):
    if (
        path.is_symlink()
        or not path.is_file()
        or path.stat().st_nlink != 1
        or path.stat().st_size > 16 * 1024 * 1024
    ):
        raise ValueError(
            'Missing/aliased ordinary provenance; restore original evidence, never relabel a candidate'
        )
    try:
        return json.loads(path.read_text(), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(
            'Corrupt ordinary provenance; retain failure and restore original evidence'
        ) from error


def resources_of(bundle):
    """Packaged resources of a producer: macOS .app bundle or Windows release dir."""
    if bundle.suffix == '.app':
        return bundle / 'Contents/Resources/resources'
    return bundle / 'resources'


def provenance(bundle):
    value = document(resources_of(bundle) / 'provenance.json')
    if (
        not isinstance(value, dict)
        or type(value.get('version')) is not int
        or value['version'] != VERSION
    ):
        raise ValueError(
            'Unsupported ordinary provenance; restore original evidence, never relabel a bundle'
        )
    for field in ['sourceFingerprint', 'buildSourceFingerprint', 'buildContext']:
        if (
            not isinstance(value.get(field), str)
            or len(value[field]) != 64
            or any(c not in '0123456789abcdef' for c in value[field])
        ):
            raise ValueError('Malformed ordinary identity; restore original evidence, never rebind')
    return value


def is_path_variable(name):
    return (name.upper() if platform_files.WINDOWS else name) == 'PATH'


def path_entry_hashes(environment):
    """Hash the normalized PATH already selected for the full context key."""
    for name, value in environment.items():
        if is_path_variable(name):
            return [hashlib.sha256(entry.encode()).hexdigest() for entry in value.split(os.pathsep)]
    return []


def write_windows_path_detail(path, data):
    """Create with a private ACL: Windows ignores POSIX privacy bits."""
    system_root = os.getenv('SystemRoot')
    if not system_root:
        raise OSError('Windows system directory unavailable')
    powershell = Path(system_root) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    subprocess.run(
        [
            str(powershell),
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "$ErrorActionPreference = 'Stop'; "
            '$acl = [System.Security.AccessControl.FileSecurity]::new(); '
            '$acl.SetAccessRuleProtection($true, $false); '
            '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User; '
            '$rule = [System.Security.AccessControl.FileSystemAccessRule]::new('
            "$sid, 'FullControl', 'Allow'); "
            '$acl.AddAccessRule($rule); '
            '$stream = [System.IO.FileStream]::new($env:OUTBEAT_PATH_DETAIL_TEMP, '
            "'CreateNew', 'Write', 'None', 4096, 'None', $acl); "
            '$writer = [System.IO.StreamWriter]::new($stream); '
            'try { $writer.Write([Console]::In.ReadToEnd()) } finally { $writer.Dispose() }',
        ],
        env={**os.environ, 'OUTBEAT_PATH_DETAIL_TEMP': str(path)},
        input=data,
        capture_output=True,
        check=True,
        timeout=20,
    )


def publish_path_detail(dist, context):
    data = json.dumps(
        {'version': 1, 'context': context['key'], 'entries': context['pathEntryHashes']}
    ).encode('ascii')
    with tempfile.TemporaryDirectory(dir=dist, prefix='ordinary-path-detail-') as staging:
        temporary = Path(staging) / PATH_DETAIL
        if platform_files.WINDOWS:
            write_windows_path_detail(temporary, data)
        else:
            fd = platform_files.open_nofollow(
                temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600
            )
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)
        os.replace(temporary, dist / PATH_DETAIL)


@stage('build-context')
def context_identity(repo, snapshot, *, include_path_detail=False):
    lock = preparation_directory(repo) / 'native-smoke.lock'
    fd = platform_files.open_nofollow(lock, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        info = os.fstat(fd)
        current = lock.stat()
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or not platform_files.owned(fd)
            or (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino)
        ):
            raise ValueError('Foreign/replaced preparation lock refused')
        inputs = build_inputs(repo, snapshot['buildSource'], MODE)
        key = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
        components = {
            name: hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()
            for name, value in inputs.items()
            if name != 'environment'
        }
        components['environment'] = {
            name: hashlib.sha256(value.encode()).hexdigest()
            for name, value in inputs['environment'].items()
        }
        identity = {
            'key': hashlib.sha256(json.dumps([key, info.st_dev, info.st_ino]).encode()).hexdigest(),
            'components': components,
        }
        if include_path_detail:
            identity['pathEntryHashes'] = path_entry_hashes(inputs['environment'])
        return identity
    finally:
        os.close(fd)


def context_key(repo, snapshot):
    return context_identity(repo, snapshot)['key']


def environment_changes(original, current):
    """Added, removed and changed variable names, or None without usable detail."""
    if not all(
        isinstance(side, dict) and all(isinstance(hash_, str) for hash_ in side.values())
        for side in (original, current)
    ):
        return None
    return {
        'added': current.keys() - original.keys(),
        'removed': original.keys() - current.keys(),
        'changed': {
            name for name in original.keys() & current.keys() if original[name] != current[name]
        },
    }


def read_path_detail(path, context):
    limit = 1024 * 1024
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            return None
        fd = platform_files.open_nofollow(path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0))
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
                return None
            data = stream.read(limit + 1)
            if len(data) > limit or stable(os.fstat(fd)) != stable(info):
                return None
        value = json.loads(data, object_pairs_hook=unique_object)
    except (OSError, ValueError, RecursionError):
        return None
    if (
        not isinstance(value, dict)
        or type(value.get('version')) is not int
        or value['version'] != 1
        or value.get('context') != context
        or not isinstance(entries := value.get('entries'), list)
        or not all(
            isinstance(entry, str)
            and len(entry) == 64
            and all(c in '0123456789abcdef' for c in entry)
            for entry in entries
        )
        or len(set(entries)) != len(entries)
    ):
        return None
    return entries


def path_difference(path, context, current):
    original = read_path_detail(path, context)
    if original is None or original == current:
        return ''
    built_entries, current_entries = set(original), set(current)
    added = [str(i) for i, entry in enumerate(current, 1) if entry not in built_entries]
    removed = [str(i) for i, entry in enumerate(original, 1) if entry not in current_entries]
    detail = [f'build entries: {len(original)}, current entries: {len(current)}']
    if added:
        detail.append('added at current positions ' + ', '.join(added))
    if removed:
        detail.append('removed from build positions ' + ', '.join(removed))
    if not added and not removed:
        detail.append('same entries, order changed')
    return ' [' + '; '.join(detail) + ']'


def environment_difference(original, current, describe_path):
    """Names of added, removed or changed variables, or '' without usable detail."""
    groups = environment_changes(original, current)
    if groups is None:
        return ''
    return '; '.join(
        label
        + ': '
        + ', '.join(
            name + (describe_path() if is_path_variable(name) else '') for name in sorted(names)
        )
        for label, names in groups.items()
        if names
    )


def environment_recovery_hint(value, current):
    """Offer specific recovery only for known PATH and npm configuration differences."""
    original = value.get('buildContextComponents')
    if not isinstance(original, dict) or original.keys() != current['components'].keys():
        return ''
    changed = [
        name for name in current['components'] if original[name] != current['components'][name]
    ]
    if changed != ['environment']:
        return ''
    groups = environment_changes(original['environment'], current['components']['environment'])
    if groups is None:
        return ''
    names = {name.upper() for group in groups.values() for name in group}
    if names == {'PATH'}:
        return PATH_ONLY_HINT
    npm_names = names - {'PATH'}
    if npm_names and all(name.startswith('NPM_CONFIG_') for name in npm_names):
        return NPM_LAUNCH_HINT
    return ''


def context_difference(value, current, dist=None):
    """Diagnostic only: component hashes never substitute for the complete key.

    Legacy v2 producers without components may still match the exact key. A
    mismatch with missing/malformed detail is unknown, never permission to rebind.
    Report categories and, for the environment, variable names; never values or paths.
    """
    original = value.get('buildContextComponents')
    if not isinstance(original, dict) or original.keys() != current['components'].keys():
        return 'unknown (missing or incompatible original context detail)'
    changed = [
        name for name in current['components'] if original[name] != current['components'][name]
    ]

    def describe_path():
        if dist is None:
            return ''
        return path_difference(
            dist / PATH_DETAIL, value['buildContext'], current['pathEntryHashes']
        )

    labels = []
    for name in sorted(changed):
        names = (
            environment_difference(original[name], current['components'][name], describe_path)
            if name == 'environment'
            else ''
        )
        labels.append(name + ' (' + names + ')' if names else name)
    return ', '.join(labels) if labels else 'preparation lock identity'


def preparation_directory(repo):
    dist = repo / 'dist'
    dist.mkdir(exist_ok=True)
    if dist.is_symlink() or dist.resolve(strict=True) != dist:
        raise ValueError('Canonical worktree preparation directory required')
    return dist


def producer_platform(bundle):
    return platform_target.MACOS if bundle.suffix == '.app' else platform_target.WINDOWS


@stage('producer-inventory')
def producer_inventory(repo, bundle, workspace):
    from release_smoke import audit

    if producer_platform(bundle) == platform_target.WINDOWS:
        platform_target.require_host(platform_target.WINDOWS)
        return windows_producer_inventory(repo, bundle, workspace)
    return audit(bundle)


@stage('verify-ordinary')
def verify_ordinary(repo, bundle, source, inventory, workspace=None):
    """Caller owns the preparation lock. A stamp is not a substitute for rehashing."""
    if workspace is None:
        workspace = preparation_directory(repo)
    if (
        bundle.resolve(strict=True) != bundle
        or producer_inventory(repo, bundle, workspace) != inventory
    ):
        raise ValueError('Ordinary inventory/alias changed')
    current = source_snapshot(repo)
    if current['source'] != source:
        raise ValueError('Current driver/source changed before ordinary verification')
    value = provenance(bundle)
    captured_context = context_identity(repo, current, include_path_detail=True)
    context = captured_context['key']
    if value['buildSourceFingerprint'] != current['buildSource']:
        raise ValueError(
            'Ordinary build inputs/context mismatch: source changed; restore original inputs. '
            'Never rebind provenance or rebuild a remotely selected candidate'
        )
    if value['buildContext'] != context:
        hint = environment_recovery_hint(value, captured_context)
        raise ValueError(
            'Ordinary build inputs/context mismatch: '
            + context_difference(value, captured_context, repo / 'dist')
            + '; restore the original build inputs/toolchain/environment and retry verification. '
            'Never replay unverified environment, edit stamps or rebuild a remotely selected candidate'
            + hint
        )
    info = bundle.stat()
    expected = {
        'version': VERSION,
        'mode': MODE,
        'bundle': str(bundle),
        'bundleIdentity': [info.st_dev, info.st_ino],
        'source': value['sourceFingerprint'],
        'buildSource': current['buildSource'],
        'context': context,
        'inventory': inventory_hash(inventory),
    }
    if producer_platform(bundle) != platform_target.MACOS:
        expected['platform'] = producer_platform(bundle)
    if document(repo / 'dist' / STAMP) != expected:
        raise ValueError(
            'Missing/stale ordinary build stamp or changed inventory; restore original producer/evidence. '
            'Never edit stamps or substitute a copied producer'
        )
    if source_snapshot(repo) != current or context_key(repo, current) != context:
        raise ValueError('Inputs changed during ordinary verification')
    return {
        'provenance': value,
        'current': current,
        'context': context,
        'inventory': expected['inventory'],
    }


@contextlib.contextmanager
def ordinary_preparation(repo, bundle, source, scratch):
    """Serialize the original artifact through final preservation, never share writable runs."""
    from native_smoke import private_json

    decision = {
        'mode': MODE,
        'decision': 'refused',
        'reason': 'verification incomplete',
        'stageRequests': {'nextBuild': 0, 'resourceAssembly': 0, 'nativeBuild': 0},
    }
    started = time.monotonic()
    with preparation_lock(preparation_directory(repo)):
        try:
            with stage('producer-verification'):
                inventory = producer_inventory(repo, bundle, scratch)
                verified = verify_ordinary(repo, bundle, source, inventory)
            decision.update(
                {
                    'decision': 'hit',
                    'reason': 'verified build inputs, context and complete inventories',
                    'artifactBuildSource': verified['current']['buildSource'],
                    'currentSource': source,
                    'artifactOriginalSource': verified['provenance']['sourceFingerprint'],
                    'buildContext': verified['context'],
                    'artifactInventoryHash': verified['inventory'],
                }
            )
            decision['freshScenarioOutcome'] = 'incomplete'
            yield verified, inventory
            with stage('producer-preservation'):
                verify_ordinary(repo, bundle, source, inventory, scratch)
            decision['freshScenarioOutcome'] = 'completed; consult scenario receipt for assertions'
        except BaseException as error:
            decision['freshScenarioOutcome'] = 'failed or incomplete'
            decision['failure'] = (
                type(error).__name__ + ': inspect retained verification/scenario evidence'
            )
            if decision['decision'] == 'refused' and isinstance(error, ValueError):
                decision['reason'] = str(error)[:240]
            raise
        finally:
            decision['elapsedSeconds'] = time.monotonic() - started
            private_json(scratch / ('ordinary-reuse-' + str(uuid.uuid4()) + '.json'), decision)


def run_build(command, *, cwd):
    subprocess.run(command, cwd=cwd, check=True)


def producer(repo, platform_id):
    """The legitimate full-build output for a target (Windows: release dir)."""
    if platform_id == platform_target.WINDOWS:
        return repo / 'src-tauri/target/x86_64-pc-windows-msvc/release'
    bundles = repo / 'src-tauri/target/aarch64-apple-darwin/release/bundle/macos'
    return bundles / 'Outbeat.app'


@stage('windows-producer-inventory')
def windows_producer_inventory(repo, bundle, workspace):
    """Installer + non-installing payload identity of a Windows producer."""
    import release_metadata
    import windows_package
    from release_smoke import audit

    version = release_metadata.check(repo)[0]
    installer = windows_package.installer_path(repo, version)
    seven_zip = windows_package.extractor()
    extracted, payload = windows_package.payload(seven_zip, installer, workspace)
    windows_package.check_payload(payload, bundle, resources_of(bundle))
    inventory = audit(extracted / windows_package.BINARY, extra=extracted / 'resources')
    inventory['installer:' + installer.name] = windows_package.digest(installer)
    return inventory


def build_ordinary(repo, platform_id=None):
    """Full desktop:build semantics, under the same worktree lock as ordinary reuse."""
    from release_smoke import audit

    platform_id = platform_target.require_host(platform_id or platform_target.host())
    target = platform_target.target(platform_id)
    with preparation_lock(preparation_directory(repo)):
        with stage('build-input-identity'):
            before = source_snapshot(repo)
            captured_context = context_identity(repo, before, include_path_detail=True)
        context = captured_context['key']
        with stage('build-resources'):
            if platform_id == platform_target.WINDOWS:
                run_build(['npm.cmd', 'run', 'desktop:resources'], cwd=repo)
            else:
                run_build(['npm', 'run', 'desktop:resources'], cwd=repo)
        with stage('build-native'):
            if platform_id == platform_target.WINDOWS:
                run_build(
                    [
                        str(repo / 'node_modules/.bin/tauri.cmd'),
                        'build',
                        '--target',
                        target['triple'],
                        '--bundles',
                        'nsis',
                        '--no-sign',
                        '--no-binary-patching',
                        '--ci',
                    ],
                    cwd=repo,
                )
            else:
                run_build(
                    [
                        str(repo / 'node_modules/.bin/tauri'),
                        'build',
                        '--target',
                        target['triple'],
                        '--bundles',
                        'app',
                        '--no-sign',
                        '--no-binary-patching',
                        '--ci',
                    ],
                    cwd=repo,
                )
        bundle = producer(repo, platform_id)
        with stage('build-output-identity'):
            value = provenance(bundle)
            if platform_id == platform_target.WINDOWS:
                workspace = preparation_directory(repo) / ('windows-identity-' + str(uuid.uuid4()))
                workspace.mkdir()
                inventory = windows_producer_inventory(repo, bundle, workspace)
            else:
                inventory = audit(bundle)
            unchanged = source_snapshot(repo) == before and context_key(repo, before) == context
        if (
            not unchanged
            or value['sourceFingerprint'] != before['source']
            or value['buildSourceFingerprint'] != before['buildSource']
            or value['buildContext'] != context
        ):
            print(
                json.dumps(
                    {
                        'ordinaryBuildRefused': True,
                        'before': {name: captured_context[name] for name in ('key', 'components')},
                        'after': context_identity(repo, source_snapshot(repo)),
                        'assembled': value.get('buildContextComponents'),
                    },
                    sort_keys=True,
                )
            )
            raise ValueError(
                'Inputs changed during full ordinary build; no reusable stamp published'
            )
        info = bundle.stat()
        saved = {
            'version': VERSION,
            'mode': MODE,
            'bundle': str(bundle),
            'bundleIdentity': [info.st_dev, info.st_ino],
            'source': before['source'],
            'buildSource': before['buildSource'],
            'context': context,
            'inventory': inventory_hash(inventory),
        }
        if platform_id != platform_target.MACOS:
            saved['platform'] = platform_id
        temporary = repo / 'dist' / ('ordinary-stamp-' + str(uuid.uuid4()))
        with temporary.open('x') as stream:
            json.dump(saved, stream)
        os.replace(temporary, repo / 'dist' / STAMP)
        try:
            publish_path_detail(repo / 'dist', captured_context)
        except (OSError, subprocess.SubprocessError):
            print('Ordinary build stamped; private PATH difference detail could not be saved.')
        print('Full ordinary build complete; stable v2 identity and complete inventory stamped.')


def check_node_version(repo):
    required = json.loads(platform_target.INPUTS.read_text(encoding='utf-8'))['nodeVersion']
    major = required.split('.')[0]
    try:
        output = subprocess.check_output(
            ['node', '--version'], cwd=repo, timeout=10, stderr=subprocess.STDOUT
        ).decode(errors='replace')
        found = output.strip()
    except (OSError, subprocess.SubprocessError):
        found = 'unavailable'
    if not found.startswith(f'v{major}.') or '-' in found:
        raise SystemExit(
            f'desktop:build requires Node {major}.x (use v{required}); found {found}.\n'
            'Install the recommended version if needed and select it in this build shell.\n'
            'With nvm, run:\n'
            f'  nvm install {required}\n'
            f'  nvm use {required}\n'
            '  npm ci\n'
            '  npm run desktop:build'
        )


def check_rust_version(repo):
    with (repo / 'rust-toolchain.toml').open('rb') as pin:
        required = tomllib.load(pin)['toolchain']['channel']
    compiler = os.environ.get('RUSTC') or os.environ.get('CARGO_BUILD_RUSTC') or 'rustc'
    try:
        output = subprocess.check_output(
            [compiler, '--version'], cwd=repo / 'src-tauri', timeout=10, stderr=subprocess.STDOUT
        ).decode(errors='replace')
        name, _, version = output.strip().partition(' ')
        found = version.split()[0] if name == 'rustc' and version.strip() else 'unreadable'
    except (OSError, subprocess.SubprocessError):
        found = 'unavailable'
    if found != required:
        raise SystemExit(
            f'desktop:build requires rustc {required}; found {found}.\n'
            'Clear any RUSTUP_TOOLCHAIN, RUSTC, CARGO_BUILD_RUSTC or rustup directory override.\n'
            "Put rustup's rustc and cargo shims first on PATH so they use rust-toolchain.toml,\n"
            'then run from the repository root:\n'
            '  npm run desktop:build'
        )


if __name__ == '__main__':
    from release_metadata import check

    root = Path(__file__).resolve().parents[2]
    check_node_version(root)
    check_rust_version(root)
    check(root)
    from release_timing import recording

    with recording('ordinary-build', report=platform_target.host() == platform_target.WINDOWS):
        build_ordinary(root, platform_target.host())
