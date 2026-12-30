#!/usr/bin/env python3
"""Finite installed Windows render/persistence/uninstall scenario.

Only explicit GitHub-hosted Windows invocation on a selected host (Windows
Server 2025 x64, or Windows 11 ARM64 running the x64 app under emulation),
authored/keyless state and the freshly verified installer. No normal singleton,
WebView download, elevation, external machine, arbitrary script/input or
release operation.
"""

import argparse
import contextlib
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

from native_smoke import REPO, Run, fingerprint, listening, port, private_json, readonly
from ordinary_identity import inventory_hash, ordinary_preparation, source_snapshot
import platform_files
import windows_package
import windows_release
import windows_smoke_evidence as evidence
import windows_smoke_state as state
import windows_smoke_process as process
import writer_lock
import release_timing as timing

PRODUCT_ID = 'com.codexa.garmin-trainer.desktop'
MACHINE_X64 = 0x8664
MACHINE_ARM64 = 0xAA64
WINDOWS11_BUILD = 22000
PRODUCT = windows_package.PRODUCT
UNINSTALL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + PRODUCT
MANUFACTURER_KEY = 'Software\\codexa\\' + PRODUCT


def startup_diagnostic(root, launch, exit_code):
    """Only fixed enums/booleans/numeric exit status may reach the CI console.
    Raw native logs, paths, descriptors and capabilities remain runner-local."""
    stages = {
        'mode',
        'descriptor-file',
        'descriptor-json',
        'descriptor-fields',
        'root-directory',
        'root-lease',
        'owner-file',
        'owner-binding',
        'config',
        'app-data',
        'profile',
        'setup-profile',
        'tmp',
        'screenshots',
        'tokens',
        'database-file',
        'artifact-executable',
        'artifact-layout',
        'artifact-files',
        'artifact-inventory-digest',
        'compiled-resource-identity',
        'artifact',
        'settings',
        'owner-pipe',
        'state-binding',
    }
    runtime_errors = {
        b'Isolated ordinary-run admission refused; no normal-state fallback.': 'isolation-integrity',
        b"Outbeat couldn't find the files it needs. Reinstall Outbeat.": 'resource-location',
        b"Outbeat couldn't find or read the settings file. If you moved it, put it back and reopen Outbeat.": 'private-file-read',
        b"Outbeat can't use this settings file safely. Restore a backup only your account can access, not a shortcut or link.": 'private-file-safety',
        b"Outbeat couldn't read the saved settings. Keep the original file and try the Outbeat version that last saved it.": 'private-settings',
        b"Outbeat couldn't check which settings were saved. Reopen Settings before saving again.": 'settings-revision',
        b"Outbeat couldn't run a file it needs to check settings. Reinstall Outbeat.": 'settings-validator-spawn',
        b"Outbeat couldn't use these settings. Check the database location, dates, service addresses and any advanced settings you changed.": 'settings-validator-rejected',
        b'Checking settings took too long. Your settings are unchanged. Quit and reopen Outbeat before trying again.': 'settings-validator-timeout',
        b"Outbeat couldn't understand the result of its settings check. Quit and reopen Outbeat.": 'settings-validator-protocol',
        b"Outbeat couldn't use the settings it checked. Open Settings and review your changes.": 'settings-validator-invalid',
        b"Outbeat couldn't run a file it needs to start. Reinstall Outbeat.": 'backend-spawn',
        b"Outbeat couldn't take control of its local service, so it stopped it. Quit and reopen Outbeat.": 'backend-ownership',
        b'The local service stopped receiving settings. Quit and reopen Outbeat.': 'backend-activation',
        b'The local service stopped before it was ready. Quit Outbeat, then open it again.': 'backend-exited',
        b'The local service took too long to start. Quit Outbeat, then open it again.': 'backend-timeout',
        b"The local service couldn't use your saved settings. Open Settings and check the provider keys and database location.": 'backend-configuration',
        b"Outbeat couldn't open your database. Check that the file and its folder can be read and written, then reopen.": 'backend-database',
        b'Another Outbeat window or tool is using your data. Quit it, then reopen Outbeat.': 'upgrade-in-use',
        b"Outbeat couldn't make a verified backup, so your data wasn't changed. Free disk space or check the backups folder beside your database, then reopen.": 'upgrade-backup',
        b"Outbeat can't use the backups folder beside your database, so your data wasn't changed. Its permissions are too open to other accounts, or it isn't a normal folder. Rename that folder so Outbeat can make a new one, then reopen.": 'upgrade-backup-folder',
        b"The upgrade didn't finish, so your data wasn't changed. A backup is in the backups folder beside your database. If the disk is full, free space, then reopen.": 'upgrade-failed',
        b'A newer Outbeat has opened this data. Install that version to use it. Nothing was changed.': 'database-newer',
        b"Your database didn't pass its check. Nothing was changed.": 'database-damaged',
        b"This database is older than Outbeat can upgrade, or isn't Outbeat data. Nothing was changed.": 'database-unsupported',
        b'The data upgrade was interrupted. Your data is safe; reopen Outbeat to finish it.': 'upgrade-interrupted',
        b"Outbeat couldn't get sole access to write to your database. Quit any other copy of Outbeat or tool using it, then reopen. Don't remove database lock files to force it open.": 'backend-writer',
        b"An app file failed to load. Reinstall Outbeat from the official download; don't bypass safety checks to use this copy.": 'backend-resources',
        b"Its local service didn't start. Quit Outbeat, then open it again.": 'backend-refused',
        b"Outbeat couldn't create the main window. Quit and reopen Outbeat.": 'desktop-window',
        b'Isolated result capability unavailable': 'result-capability',
    }
    try:
        raw = state.read_file(root / f'native-{launch}.log', 64 * 1024)
    except (OSError, ValueError):
        raw, available = b'', False
    else:
        available = True
    found = re.findall(rb'Isolated admission refused at ([a-z-]{1,48})', raw)
    lower = raw.lower()
    runtime = re.findall(rb'Isolated runtime startup refused: ([^\r\n]{1,320})', raw)
    hresults = re.findall(rb'(?m)^Isolated desktop window hresult: (-?[0-9]{1,11})\r?$', raw)
    validation_codes = {
        b'SQLITE_BUSY',
        b'SQLITE_LOCKED',
        b'SQLITE_CANTOPEN',
        b'SQLITE_CORRUPT',
        b'SQLITE_NOTADB',
        b'SQLITE_READONLY',
        b'SQLITE_ERROR',
        b'SQLITE_IOERR',
        b'MODULE_NOT_FOUND',
        b'ERR_DLOPEN_FAILED',
        b'canonical-path',
        b'database-file',
        b'database-schema',
        b'database-newer',
        b'database-unsupported',
        b'database-integrity',
        b'database-compatibility',
        b'database-control',
        b'unavailable',
    }
    validation = re.findall(
        rb'(?m)^Desktop settings validation: (fields|database) ([A-Za-z_-]{1,48})\r?$', raw
    )
    modules = {
        b'next',
        b'better-sqlite3',
        b'@next/env',
        b'@resvg/resvg-wasm',
        b'react',
        b'react-dom',
        b'react-is',
        b'styled-jsx',
        b'bindings',
        b'file-uri-to-path',
        b'@swc/helpers',
        b'postcss',
        b'caniuse-lite',
        b'baseline-browser-mapping',
        b'@opentelemetry/api',
        b'scheduler',
        b'client-only',
        b'server-only',
        b'unavailable',
    }
    loaders = re.findall(
        rb'(?m)^Desktop settings loader: (MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|ERR_REQUIRE_ESM|EINVAL|EBADF|EPIPE|ENOENT|ENOTDIR|ENOTSOCK|EPERM|EACCES|ERR_INVALID_HANDLE_TYPE|ERR_INVALID_FD_TYPE|ERR_INVALID_ARG_VALUE|ERR_INVALID_ARG_TYPE|ERR_UNSUPPORTED_ESM_URL_SCHEME|ERR_UNKNOWN_FILE_EXTENSION|NODE_SYNTAX_ERROR|NODE_TYPE_ERROR|NODE_RANGE_ERROR|NODE_ASSERTION|NODE_BAD_OPTION) ([A-Za-z0-9@/._-]{1,96})\r?$',
        raw,
    )
    child_exits = re.findall(rb'(?m)^Desktop settings child exit: (-?[0-9]{1,11})\r?$', raw)
    transports = re.findall(
        rb'(?m)^Desktop settings transport bytes: ([0-9]{1,6}) ([0-9]{1,6})\r?$', raw
    )
    stdout_kinds = re.findall(
        rb'(?m)^Desktop settings stdout kind: (validation-refusal|unexpected-success|backend-failure|unexpected-ready|other-json|non-json)\r?$',
        raw,
    )
    return {
        'layer': 'native-startup',
        'exitCode': exit_code,
        'nativeLogAvailable': available,
        'validatorChildExits': [
            int(value) for value in child_exits[:4] if -2147483648 <= int(value) <= 2147483647
        ],
        'validatorTransport': [
            {'stdoutBytes': int(out), 'stderrBytes': int(err)}
            for out, err in transports[:4]
            if int(out) <= 128 * 1024 + 1 and int(err) <= 64 * 1024 + 1
        ],
        'validatorStdoutKinds': [value.decode('ascii') for value in stdout_kinds[:4]],
        'nativeLogBytes': len(raw) if available else None,
        'settingsLoader': [
            {
                'code': code.decode('ascii'),
                'module': (module if module in modules else b'unavailable').decode('ascii'),
            }
            for code, module in loaders[:4]
        ],
        'settingsValidation': [
            {
                'stage': stage.decode('ascii'),
                'code': (code if code in validation_codes else b'unavailable').decode('ascii'),
            }
            for stage, code in validation[:4]
        ],
        'runtimeStartupCodes': sorted(
            {runtime_errors[value] for value in runtime if value in runtime_errors}
        ),
        'windowHresults': sorted(
            {int(value) for value in hresults if -2147483648 <= int(value) < 0}
        ),
        'admissionStages': sorted(
            {value.decode('ascii') for value in found if value.decode('ascii') in stages}
        ),
        'admissionRefused': b'Isolated ordinary-run admission refused' in raw,
        'runtimeStartupFailure': b'isolated startup:' in raw
        or b'Isolated runtime startup refused:' in raw,
        'panic': b'panicked at' in lower,
        'webviewMentioned': b'webview' in lower,
        'consoleMentioned': b'console' in lower,
        'loaderDllMissing': exit_code in (0xC0000135, -1073741515),
    }


def inventory(root):
    state.canonical(root)
    result = {}
    for path in sorted(root.rglob('*')):
        state.canonical(path)
        if path.is_dir():
            continue
        if not path.is_file() or path.stat().st_nlink != 1:
            raise ValueError('Unexpected installed/state object')
        result[path.relative_to(root).as_posix()] = windows_package.digest(path)
    if not result or len(result) > 50000:
        raise ValueError('Empty/overbound inventory')
    return result


@timing.stage('installed-payload-admission')
def installed_payload(program, expected):
    actual = inventory(program)
    if set(actual) != set(expected) | {'uninstall.exe'} or any(
        actual.get(key) != value for key, value in expected.items()
    ):
        raise ValueError('Installed payload differs from verified installer')
    if windows_package.pe_machine(program / 'uninstall.exe') not in (0x14C, 0x8664):
        raise ValueError('Generated NSIS uninstaller is not PE')
    return actual


def registration():
    import winreg

    result = {}
    for hive_name, hive in [
        ('user', winreg.HKEY_CURRENT_USER),
        ('machine', winreg.HKEY_LOCAL_MACHINE),
    ]:
        for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
            for name, path in [('uninstall', UNINSTALL_KEY), ('manufacturer', MANUFACTURER_KEY)]:
                try:
                    key = winreg.OpenKey(hive, path, 0, winreg.KEY_READ | view)
                except FileNotFoundError:
                    continue
                with key:
                    values = {}
                    for index in range(winreg.QueryInfoKey(key)[1]):
                        field, value, kind = winreg.EnumValue(key, index)
                        if kind not in (winreg.REG_SZ, winreg.REG_DWORD):
                            raise ValueError('Unexpected product registration type')
                        values[field] = value
                result[f'{hive_name}-{view}-{name}'] = values
    return result


def shortcuts():
    programs = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs'
    link = PRODUCT + '.lnk'
    return [
        Path(os.environ['USERPROFILE']) / 'Desktop' / link,
        programs / link,
        programs / PRODUCT / link,
    ]


def native_machine():
    """The host's native machine type, independent of this process's emulation."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.IsWow64Process2.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.USHORT),
        ctypes.POINTER(wintypes.USHORT),
    ]
    kernel.IsWow64Process2.restype = wintypes.BOOL
    process, native = wintypes.USHORT(), wintypes.USHORT()
    if not kernel.IsWow64Process2(
        kernel.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(native)
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    return native.value


def select_host(host):
    """Admit only the explicitly selected hosted environment, never whatever runs."""
    version = sys.getwindowsversion()
    native = native_machine()
    runner = os.environ.get('RUNNER_ARCH')
    if host == evidence.SERVER:
        admitted = (
            native == MACHINE_X64
            and runner == 'X64'
            and os.environ.get('PROCESSOR_ARCHITECTURE') == 'AMD64'
            and version.product_type == 3
        )
    elif host == evidence.WINDOWS11:
        admitted = (
            native == MACHINE_ARM64
            and runner == 'ARM64'
            and version.product_type == 1
            and version.build >= WINDOWS11_BUILD
        )
    else:
        admitted = False
    if not admitted:
        raise ValueError('Selected hosted Windows environment required: ' + str(host))
    return {'host': host, 'osBuild': str(version.build), **evidence.HOSTS[host]}


def prerequisite(host):
    if (
        not platform_files.WINDOWS
        or os.environ.get('GITHUB_ACTIONS') != 'true'
        or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
    ):
        raise ValueError('Explicit ephemeral GitHub-hosted Windows runner required')
    selected = select_host(host)
    source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
    if source != os.environ.get('TESTED_SOURCE') or not re.fullmatch('[0-9a-f]{40}', source):
        raise ValueError('Dispatch/build source differs from actual checkout')
    if subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=REPO):
        raise ValueError('Dirty source refused')
    config = json.loads((REPO / 'src-tauri/tauri.conf.json').read_text())
    if config['identifier'] != PRODUCT_ID or config.get('bundle', {}).get('publisher') is not None:
        raise ValueError('Installer registration schema changed; review finite ownership first')
    if registration() or any(path.exists() for path in shortcuts()):
        raise ValueError('Pre-existing registration/shortcut; no foreign installation adoption')
    appdata = Path(os.environ['APPDATA']) / PRODUCT_ID
    if os.path.lexists(appdata) or os.path.lexists(Path(os.environ['LOCALAPPDATA']) / PRODUCT):
        raise ValueError('Pre-existing product app-data/program path refused')
    import winreg

    runtime = None
    key = r'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, key, 0, winreg.KEY_READ | winreg.KEY_WOW64_32KEY) as opened:
                value = winreg.QueryValueEx(opened, 'pv')[0]
                if re.fullmatch(r'[0-9]+(?:\.[0-9]+){3}', value) and value != '0.0.0.0':
                    runtime = value
        except FileNotFoundError:
            pass
    if not runtime:
        raise ValueError('WebView2 unavailable; no prerequisite install/download')
    return source, runtime, appdata, selected


def assert_preserved(database, before, config, settings, appdata, markers):
    with contextlib.closing(readonly(database)) as opened:
        if fingerprint(opened) != before:
            raise ValueError('Saved synthetic Goals/DB changed during uninstall')
    if inventory(appdata) != markers or inventory(config) != settings:
        raise ValueError('Real app-data marker or run settings lost/changed during uninstall')


@timing.stage('installer-process-tree')
def execute_installer(executable, arguments, *, cwd, timeout=120):
    code = process.execute(executable, arguments, cwd=cwd, timeout=timeout)
    if code:
        raise ValueError('Installer/uninstaller returned nonzero: ' + str(code))
    return code


WEBVIEW_QUERY_SECONDS = 60


def webview_processes(profile):
    """Count WebView2 processes using this run's profile. A CIM query with command
    lines takes tens of seconds on the emulated Windows 11 ARM runner."""
    script = "$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:OWNED_WEBVIEW_PROFILE, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count"
    executable = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    result = subprocess.run(
        [str(executable), '-NoProfile', '-NonInteractive', '-Command', script],
        env={**os.environ, 'OWNED_WEBVIEW_PROFILE': str(profile)},
        capture_output=True,
        timeout=WEBVIEW_QUERY_SECONDS,
        check=True,
    )
    return int(result.stdout.decode('utf8').strip())


def build_identity(record):
    """The ordinary build identity a release record binds (same values as producer admission)."""
    return {
        'source': record['originalSource'],
        'buildSource': record['buildSource'],
        'buildContext': record['buildContext'],
    }


class InstalledRun(Run):
    def __init__(self, scratch, program, identity, installed, verify_current, seed_source=REPO):
        self.id = str(uuid.uuid4())
        self.root = state.mkdir(scratch / ('ordinary-' + self.id))
        self.pin = state.PinnedRoot(self.root)
        for name in ['config', 'app-data', 'profile', 'setup-profile', 'tmp', 'screenshots']:
            state.mkdir(self.root / name)
        state.write_file(self.root / 'owner', self.id.encode())
        self.database = self.root / 'trainer.sqlite'
        node = REPO / 'node_modules/.bin/tsx.cmd'
        result = subprocess.run(
            [
                str(node),
                str(seed_source / 'scripts/desktop/windows_smoke_seed.ts'),
                datetime.now(timezone.utc).date().isoformat(),
            ],
            cwd=seed_source,
            env={**os.environ, 'NODE_PATH': str(REPO / 'node_modules')},
            capture_output=True,
            timeout=60,
        )
        if (
            result.returncode
            or not result.stdout.startswith(b'SQLite format 3\0')
            or len(result.stdout) > 16 * 1024 * 1024
        ):
            raise ValueError('Existing authored synthetic recipe refused')
        state.write_file(self.database, result.stdout)
        with contextlib.closing(readonly(self.database)) as database:
            self.original = fingerprint(database)
        private_json(
            self.root / 'config/settings-v2.json',
            {
                'version': 2,
                'keys': {},
                'fields': {
                    'DATABASE_PATH': str(self.database),
                    'AI_PROVIDER': 'ollama',
                },
            },
        )
        self.config = {
            'runId': self.id,
            'root': str(self.root),
            'source': identity['source'],
            'token': os.urandom(32).hex(),
            'port': port(),
        }
        self.build_source = identity['buildSource']
        self.build_context = identity['buildContext']
        self.artifact = inventory_hash(installed)
        self.program, self.installed, self.verify_current = program, installed, verify_current
        self.binary = program / windows_package.BINARY
        self.boot, self.previous_boot, self.previous_token = None, None, None
        self.child, self.origin, self.observer, self.shutdown_failure = None, None, None, None
        self.backend_handles = []
        self.launches, self.pids, self.commands = 0, [], []
        self.before_start = self.check_current
        self.descriptor_path = self.root / 'launch.json'
        self.descriptor = {
            'schemaVersion': 2,
            'runId': self.id,
            'root': str(self.root),
            'sourceFingerprint': self.config['source'],
            'buildSourceFingerprint': self.build_source,
            'buildContext': self.build_context,
            'artifactInventoryHash': self.artifact,
            'controlPort': self.config['port'],
            'capability': self.config['token'],
        }
        state.write_file(self.descriptor_path, json.dumps(self.descriptor).encode())
        self.descriptor_bytes = state.read_file(self.descriptor_path, 16 * 1024)

    def rebind(self, identity, installed, verify_current):
        """After an upgrade, admit only the newly installed build; data roots stay the same."""
        if self.child is not None:
            raise ValueError('Rebinding requires a settled run')
        self.config['source'] = identity['source']
        self.build_source = identity['buildSource']
        self.build_context = identity['buildContext']
        self.artifact = inventory_hash(installed)
        self.installed, self.verify_current = installed, verify_current
        self.descriptor.update(
            {
                'sourceFingerprint': identity['source'],
                'buildSourceFingerprint': identity['buildSource'],
                'buildContext': identity['buildContext'],
                'artifactInventoryHash': self.artifact,
            }
        )

    def readback(self, sentinel):
        """The running build reads the persisted Goals sentinel; other Profile fields unchanged."""
        self.command({'type': 'click', 'target': 'Profile & data'})
        self.wait(
            lambda o: o['view'] == 'Profile & data' and o['profileReady'] and o['profileSaved'],
            'Persisted Profile readback',
        )
        self.command({'type': 'assert', 'target': 'Goals', 'value': sentinel})
        if self.other_profile_fields() != self.other_profile_hash:
            raise ValueError('Non-Goals Profile fields changed')

    @timing.stage('installed-native-admission-hydration')
    def start(self, binary, timeout=100):
        try:
            super().start(binary, timeout)
        except BaseException:
            diagnostic = startup_diagnostic(
                self.root, self.launches, self.child.poll() if self.child else None
            )
            if self.child is None:
                diagnostic['layer'] = 'prelaunch-verification'
            print(json.dumps(diagnostic), flush=True)
            raise
        identity = self.http('/identity')
        self.backend_handles.append(
            state.PinnedProcess(identity['backendPid'], self.program / 'resources/node.exe')
        )
        if webview_processes(self.root / 'profile') < 1:
            raise ValueError(
                'Own profile WebView processes not observable; settlement cannot be certified'
            )

    @timing.stage('installed-current-preservation')
    def check_current(self):
        self.pin.verify()
        self.verify_current()
        if (
            inventory(self.program) != self.installed
            or state.read_file(self.descriptor_path, 16 * 1024) != self.descriptor_bytes
        ):
            raise ValueError('Installed program or pinned descriptor changed')

    def spawn(self, binary, log):
        if Path(binary) != self.binary:
            raise ValueError('Only the verified installed executable may launch')
        with self.pin.lease():
            self.previous_token = self.config['token']
            self.config['token'] = os.urandom(32).hex()
            self.descriptor['capability'] = self.config['token']
            staged = self.root / ('.launch-' + str(uuid.uuid4()))
            state.write_file(staged, json.dumps(self.descriptor).encode())
            os.replace(staged, self.descriptor_path)
            self.descriptor_bytes = state.read_file(self.descriptor_path, 16 * 1024)
        self.previous_boot, self.boot = self.boot, None
        keys = [
            'SystemRoot',
            'SystemDrive',
            'windir',
            'USERPROFILE',
            'HOME',
            'APPDATA',
            'LOCALAPPDATA',
        ]
        env = {key: os.environ[key] for key in keys if key in os.environ}
        env.update(
            {
                'PATH': str(Path(os.environ['SystemRoot']) / 'System32'),
                'TEMP': str(self.root / 'tmp'),
                'TMP': str(self.root / 'tmp'),
            }
        )
        with log.open('xb') as output:
            return subprocess.Popen(
                [str(binary), '--isolated-smoke-run', str(self.descriptor_path)],
                cwd=self.root,
                env=env,
                stdin=subprocess.PIPE,
                stdout=output,
                stderr=subprocess.STDOUT,
            )

    def accept_identity(self, value):
        expected = {
            'schemaVersion': 1,
            'runId': self.id,
            'source': self.config['source'],
            'pid': self.child.pid,
            'database': str(self.database),
            'appIdentity': 'com.codexa.garmin-trainer.ordinary.r' + self.id.replace('-', ''),
            'artifactKind': 'ordinary',
            'buildMode': 'release',
            'launchMode': 'isolated',
            'controlContract': 'trainer-ordinary-isolated/v2',
            'artifactInventoryHash': self.artifact,
            'buildSourceFingerprint': self.build_source,
            'buildContext': self.build_context,
        }
        if any(value.get(key) != expected for key, expected in expected.items()):
            return False
        boot = value.get('boot')
        evidence.identifier(boot)
        if boot == self.previous_boot or (self.boot is not None and self.boot != boot):
            raise ValueError('Stale or changed native boot')
        self.boot = boot
        return True

    def request(self, command, request_id):
        if self.boot is None:
            raise ValueError('Verified native boot required')
        return {**super().request(command, request_id), 'expectedBoot': self.boot}

    @timing.stage('installed-owned-settlement')
    def stop(self):
        if self.child is not None:
            child = self.child
            if child.poll() is None:
                child.stdin.close()
            try:
                child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                self.shutdown_failure = (
                    'Owned native failed bounded pipe shutdown; no uninstaller admitted'
                )
                raise
            self.child = None
        deadline = time.monotonic() + 30 + WEBVIEW_QUERY_SECONDS
        while time.monotonic() < deadline:
            backend_port = int(self.origin.rsplit(':', 1)[1]) if self.origin else None
            if (
                not listening(self.config['port'])
                and not listening(backend_port)
                and not writer_lock.held(self.database)
                and webview_processes(self.root) == 0
                and all(handle.settled() for handle in self.backend_handles)
            ):
                with self.pin.lease():
                    pass
                self.shutdown_failure = None
                private_json(
                    self.root / ('shutdown-' + str(uuid.uuid4()) + '.json'),
                    {
                        'nativeReaped': True,
                        'endpointsWriterAndRunLeaseSettled': True,
                        'ownedRunWebviewsRemaining': 0,
                    },
                )
                return
            time.sleep(0.2)
        self.shutdown_failure = 'Owned native/backend/WebView/lease settlement incomplete'
        raise RuntimeError(self.shutdown_failure)

    def denials(self):
        for extra in [
            {'Authorization': 'Bearer wrong'},
            {'X-Smoke-Run': str(uuid.uuid4())},
            {'Origin': 'null'},
        ]:
            self.http('/identity', extra=extra, expected=403)
        request = self.request({'type': 'observe'}, str(uuid.uuid4()))
        self.http('/command', {**request, 'expectedBoot': str(uuid.uuid4())}, expected=400)
        if self.previous_boot:
            self.http(
                '/identity', extra={'Authorization': 'Bearer ' + self.previous_token}, expected=403
            )
            self.http('/command', {**request, 'expectedBoot': self.previous_boot}, expected=400)

    @timing.stage('installed-capture-restoration')
    def captures(self, staging):
        self.command({'type': 'click', 'target': 'Close Profile & data'})
        self.wait(lambda o: o['view'] == 'Trainer', 'Trainer before captures')
        images = []
        for view, rendered in [
            ('trainer', 'Trainer'),
            ('sync', 'Sync'),
            ('profile', 'Profile & data'),
        ]:
            self.command({'type': 'setViewport', 'preset': 'wide'})
            if view == 'sync':
                self.command({'type': 'click', 'target': 'Sync'})
            elif view == 'profile':
                self.command({'type': 'click', 'target': 'Back to chat'})
                self.wait(lambda o: o['view'] == 'Trainer', 'Trainer return')
                self.command({'type': 'click', 'target': 'Profile & data'})
            self.wait(lambda o: o['view'] == rendered, 'Capture view')
            for preset, dimensions in evidence.PRESETS.items():
                if preset != 'wide':
                    self.command({'type': 'setViewport', 'preset': preset})
                diagnostic = self.http('/identity')['rendererDiagnostic']
                if (diagnostic.get('width'), diagnostic.get('height')) != dimensions:
                    raise ValueError('Actual logical viewport disagrees with fixed preset')
                result = self.command({'type': 'captureView', 'view': view, 'preset': preset})
                if result.get('boundary') != 'geometry-preserving redacted own-WebView':
                    raise ValueError('Capture is not eligible masked own-WebView evidence')
                path = Path(result['capture'])
                if path.parent != self.root / 'screenshots' or not re.fullmatch(
                    r'capture-[0-9a-f-]{36}\.png', path.name
                ):
                    raise ValueError('Capture path/provenance refused')
                content = state.read_file(path, 4 * 1024 * 1024)
                evidence.png(content, dimensions)
                name = f'{view}-{preset}.png'
                state.write_file(staging / name, content)
                images.append(
                    {
                        'file': name,
                        'sha256': hashlib.sha256(content).hexdigest(),
                        'view': view,
                        'preset': preset,
                        'width': dimensions[0],
                        'height': dimensions[1],
                        'runId': self.id,
                        'bootId': self.boot,
                        'captureMethod': 'webview2-capture-preview',
                        'inputMethod': 'synthetic-dom',
                        'masked': True,
                    }
                )
        return images


@timing.stage('same-version-program-replacement')
def replace_program(installer, program, expected, registered):
    """Only the already verified same-version installer, after owned shutdown."""
    execute_installer(installer, ['/S', '/NS', '/D=' + str(program)], cwd=installer.parent)
    installed_payload(program, expected)
    if registration() != registered or any(path.exists() for path in shortcuts()):
        raise ValueError('Same-version replacement changed registration/shortcuts')


def check_registered(registered, program, version):
    """Per-user registration names the owned program and the installed version; no shortcuts."""
    if not registered or any(path.exists() for path in shortcuts()):
        raise ValueError('Installer registration/shortcut contract failed')
    for key, values in registered.items():
        if key.endswith('-uninstall') and (
            values.get('DisplayName') != PRODUCT
            or values.get('DisplayVersion') != version
            or values.get('Publisher') != 'codexa'
            or values.get('InstallLocation', '').strip('"') != str(program)
            or values.get('UninstallString') != '"' + str(program / 'uninstall.exe') + '"'
        ):
            raise ValueError('Installer registration does not name owned program/version')


@timing.stage('installer-install')
def install(installer, program, expected, version):
    """Silent per-user install of an exact verified installer into an absent owned directory."""
    if (
        any(key.endswith('-uninstall') for key in registration())
        or os.path.lexists(program)
        or any(path.exists() for path in shortcuts())
    ):
        raise ValueError('Install target/registration changed before installer execution')
    execute_installer(installer, ['/S', '/NS', '/D=' + str(program)], cwd=installer.parent)
    installed = installed_payload(program, expected)
    registered = registration()
    check_registered(registered, program, version)
    return installed, registered


@timing.stage('installer-uninstall')
def uninstall(program, registered, cwd, leftovers=None):
    """The installed uninstaller removes program/registration/shortcuts and keeps app data.

    `leftovers` names previous-version files an overlay upgrade left behind; only
    exactly those may remain in the program directory.
    """
    execute_installer(program / 'uninstall.exe', ['/S'], cwd=cwd)

    def remaining():
        if not program.exists():
            return {}
        if not any(path.is_file() for path in program.rglob('*')):
            return {}
        return inventory(program)

    deadline = time.monotonic() + 60
    while time.monotonic() < deadline and (
        (program.exists() and not leftovers)
        or any(key.endswith('-uninstall') for key in registration())
    ):
        time.sleep(0.2)
    if (
        remaining() != (leftovers or {})
        or (program.exists() and not leftovers)
        or any(key.endswith('-uninstall') for key in registration())
        or any(path.exists() for path in shortcuts())
    ):
        raise ValueError('Uninstaller program/registration/shortcut settlement failed')
    expected_remaining = {
        key: values for key, values in registered.items() if key.endswith('-manufacturer')
    }
    if registration() != expected_remaining:
        raise ValueError('Unexpected registry effects after uninstall')


@contextlib.contextmanager
def candidate(args, source, scratch):
    """The exact verified installer: this job's producer, or the run's handed-over triple."""
    if args.candidate is not None:
        with windows_release.handed_over(REPO, args.candidate, source, scratch) as (
            installer,
            verify_current,
            record,
            payload,
        ):
            yield installer, verify_current, record, payload
        return
    snapshot = source_snapshot(REPO)['source']
    with ordinary_preparation(REPO, args.producer, snapshot, scratch) as (
        verified,
        producer_inventory,
    ):
        with windows_release.transported(
            REPO, args.producer, snapshot, verified, producer_inventory, args.record, scratch
        ) as (installer, verify_current, record):
            yield (
                installer,
                verify_current,
                record,
                windows_package.expected(args.producer, args.producer / 'resources'),
            )


def allocation_roots():
    """Runner temp, or the runner user's own temp where the runner workspace's
    ancestors grant other users delete rights (the app's private-state walk refuses those)."""
    return {
        str(state.canonical(Path(os.environ['RUNNER_TEMP']))),
        str(state.canonical(Path(os.environ['LOCALAPPDATA']) / 'Temp')),
    }


def allocate(args):
    roots = allocation_roots()
    parents = {str(path.parent) for path in (args.scratch, args.evidence)}
    if len(parents) != 1 or not parents <= roots:
        raise ValueError(
            'Only exclusive direct children of one canonical runner or user temp may be allocated'
        )
    return state.mkdir(args.scratch), state.mkdir(args.evidence)


def scenario(args):
    source, runtime, appdata, host = prerequisite(args.host)
    scratch, staging = allocate(args)
    timing.attach(scratch)
    outcomes = {key: 'not-run' for key in evidence.STAGES}
    started = time.monotonic()
    phase_started = started
    durations = {}

    def completed(label, *stages):
        nonlocal phase_started
        now = time.monotonic()
        durations[label] = round(now - phase_started, 2)
        phase_started = now
        for stage in stages:
            outcomes[stage] = 'passed'
        print(
            json.dumps({'stage': label, 'outcome': 'passed', 'elapsedSeconds': durations[label]}),
            flush=True,
        )

    run = None
    try:
        with candidate(args, source, scratch) as (installer, verify_current, record, expected):
            program = scratch / 'program'
            if os.path.lexists(appdata):
                raise ValueError('Pre-existing product app-data refused')
            installed, registered = install(installer, program, expected, record['version'])
            completed('artifactVerificationAndInstall', 'install')
            state.mkdir(appdata)
            marker = appdata / 'T0341-synthetic-preservation.txt'
            state.write_file(marker, ('T0341-' + str(uuid.uuid4())).encode())
            marker_inventory = inventory(appdata)
            run = InstalledRun(scratch, program, build_identity(record), installed, verify_current)
            run.start(run.binary)
            completed('nativeAdmissionAndHydration', 'identity', 'hydration')
            run.denials()
            run.command({'type': 'click', 'target': 'Sync'})
            run.wait(lambda o: o['view'] == 'Sync', 'Hydrated Sync navigation')
            run.command({'type': 'click', 'target': 'Back to chat'})
            run.wait(lambda o: o['view'] == 'Trainer', 'Hydrated Trainer return')
            completed('navigation', 'navigation')
            sentinel = run.profile_scenario()
            completed('goalsSave', 'goalsSave')
            run.verify_restart(run.binary, sentinel)
            run.denials()
            completed('restartReadback', 'restartReadback')
            images = run.captures(staging)
            completed('captureRestore', 'captureRestore')
            run.stop()
            run.check_current()
            completed('ownedSettlement', 'settlement')
            with contextlib.closing(readonly(run.database)) as database:
                preserved = fingerprint(database)
            settings = inventory(run.root / 'config')
            verify_current()
            replace_program(installer, program, expected, registered)
            assert_preserved(
                run.database,
                preserved,
                run.root / 'config',
                settings,
                appdata,
                marker_inventory,
            )
            run.check_current()
            completed('sameVersionProgramReplacement', 'programReplacement')
            uninstall(program, registered, scratch)
            completed('uninstall', 'uninstall')
            run.stop()
            assert_preserved(
                run.database,
                preserved,
                run.root / 'config',
                settings,
                appdata,
                marker_inventory,
            )
            completed('dataPreservation', 'dataPreservation')
            manifest = {
                'schemaVersion': 3,
                'host': host['host'],
                'sourceSha': source,
                'githubRunId': os.environ['GITHUB_RUN_ID'],
                'githubAttempt': os.environ['GITHUB_RUN_ATTEMPT'],
                'os': host['os'],
                'image': os.environ.get('ImageVersion', 'unavailable'),
                'osBuild': host['osBuild'],
                'architecture': host['architecture'],
                'webview2Version': runtime,
                'installerSha256': record['artifact']['sha256'],
                'payloadSha256': record['payloadIdentity'],
                'outcomes': outcomes,
                'limits': host['limits'],
                'images': images,
            }
            private_json(staging / 'manifest.json', manifest)
            evidence.validate(
                staging,
                expected_source=source,
                expected_run=os.environ['GITHUB_RUN_ID'],
                expected_attempt=os.environ['GITHUB_RUN_ATTEMPT'],
                expected_host=host['host'],
            )
        print(
            json.dumps(
                {
                    'scenario': 'passed',
                    'outcomes': outcomes,
                    'elapsedSeconds': round(time.monotonic() - started, 2),
                    'stageDurationsSeconds': durations,
                    'images': 6,
                    'host': host['host'],
                    'osBuild': host['osBuild'],
                    'inspection': 'not performed by runner; download and inspect individually',
                    'registry': 'uninstall registration removed; NSIS manufacturer install-location metadata retained unchanged',
                    'resources': 'authored synthetic data/marker retained only until ephemeral runner expiry; no primary access/copy-back',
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
            scratch / ('outcome-' + str(uuid.uuid4()) + '.json'),
            {
                'sourceSha': source,
                'outcomes': outcomes,
                'elapsedSeconds': round(time.monotonic() - started, 2),
                'stageDurationsSeconds': durations,
                'publicationEligible': all(value == 'passed' for value in outcomes.values()),
                'inputMethod': 'synthetic DOM; trusted/native input and menus unavailable',
                'primaryAccessed': False,
                'disposition': 'job-local synthetic state expires with runner; not uploaded',
            },
        )


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', choices=sorted(evidence.HOSTS), required=True)
    for name in ['scratch', 'evidence']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--producer', type=Path, help="this job's verified producer")
    parser.add_argument('--record', type=Path, help="the producer's verified release record")
    parser.add_argument(
        '--candidate', type=Path, help='the exact release triple handed over within this run'
    )
    args = parser.parse_args(argv)
    if args.candidate is None and (args.producer is None or args.record is None):
        parser.error('choose --producer with --record, or --candidate')
    if args.candidate is not None and (args.producer is not None or args.record is not None):
        parser.error('--candidate excludes --producer/--record')
    for path in (args.producer, args.record, args.candidate):
        if path is not None:
            state.canonical(path)
    return args


def main():
    args = arguments()
    with timing.recording('windows-installed', report=True):
        scenario(args)


if __name__ == '__main__':
    main()
