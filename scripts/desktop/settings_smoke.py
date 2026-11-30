"""Nonactivating keyless native Settings smoke; no credential input, auth or general controller."""

import argparse
import contextlib
import http.client
import json
import os
import re
import signal
import time
import uuid
import smoke_resources as resources
from native_smoke import (
    Observer,
    Run,
    build,
    canonical,
    fingerprint,
    private_json,
    readonly,
    source_identity,
    listening,
)
from live_provider import LiveProvider


def wait_settings(run, predicate, label):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        value = run.command({'type': 'settings', 'action': 'observe'})
        if value.get('ready') and predicate(value):
            return value
        time.sleep(0.1)
    private_json(
        run.root / ('settings-failure-' + str(uuid.uuid4()) + '.json'),
        {'assertion': label, 'observation': value},
    )
    raise TimeoutError('Settings observation deadline: ' + label)


def reopen(run, label):
    """A completed ordinary Save/Cancel hides Settings (T0404).

    Observe the closed window first (a refused or failed action must not have
    closed it), then reopen it exactly like File → Settings…; state is retained.
    """
    wait_settings(run, lambda value: value.get('windowVisible') is False, label + ': closed')
    run.command({'type': 'settings', 'action': 'open'})
    return wait_settings(
        run, lambda value: value.get('windowVisible') is True, label + ': reopened'
    )


def stays_open(run, label):
    """Failure/refusal paths keep Settings open: no close, no reopen needed."""
    observed = run.command({'type': 'settings', 'action': 'observe'})
    if observed.get('windowVisible') is not True:
        raise ValueError('Settings closed on a failed or refused action: ' + label)
    return observed


def model_settings(run, model_id=None, write=False):
    if not run.origin or not run.origin.startswith('http://127.0.0.1:'):
        raise ValueError('Exact owned backend origin required')
    client = http.client.HTTPConnection('127.0.0.1', int(run.origin.rsplit(':', 1)[1]), timeout=5)
    try:
        body = json.dumps({'modelId': model_id}) if write else None
        client.request(
            'PATCH' if write else 'GET',
            '/api/model-settings',
            body,
            {'Content-Type': 'application/json'},
        )
        response = client.getresponse()
        raw = response.read(32769)
        if response.status != 200 or len(raw) > 32768:
            raise ValueError('Owned model metadata request failed/bounded')
        value = json.loads(raw)
        if value.get('version') != 3 or not isinstance(value.get('options'), list):
            raise ValueError('Owned model metadata schema')
        return value
    finally:
        client.close()


def dismiss_restart(run, captures, label, escape=False):
    observed = wait_settings(
        run,
        lambda value: value['restartVisible'] and value['restartFocused'],
        label + ': modal and initial focus',
    )
    if not observed['saved']:
        raise ValueError('Restart modal without confirmed Save feedback')
    if not run.command({'type': 'settings', 'action': 'restartTab'})['restartFocused']:
        raise ValueError('Modal keyboard focus escaped')
    for size in ['Wide', 'Narrow']:
        captures.append(
            {
                'scenario': label + '-modal-' + size.lower(),
                **run.command({'type': 'settings', 'action': 'captureRestart' + size}),
            }
        )
    run.command({'type': 'settings', 'action': 'restartEscape' if escape else 'restartDismiss'})
    # WebKit queues the dialog close event (and our focus return) after this
    # native completion. Observe settlement; never replay dismissal or Save.
    wait_settings(
        run,
        lambda value: not value['restartVisible'] and value['saveFocused'],
        label + ': dismissed and focus returned',
    )
    # Dismissing the notice closes Settings; reopen like File → Settings….
    reopen(run, label + ' dismissal')


def no_restart(run, label, predicate=lambda value: value['liveApplied'], closes=True):
    """No restart notice after a Save/Cancel. A clean completed one closes Settings
    (reopened here); a refused Save (closes=False) must leave it open; closes=None
    is a plain observation after a fresh open, with no Save/Cancel involved."""
    observed = wait_settings(run, predicate, label)
    if observed['restartVisible'] or observed.get('restartCopyVisible'):
        raise ValueError('Unexpected restart modal: ' + label)
    if closes:
        reopen(run, label)
    elif closes is False:
        stays_open(run, label)
    return observed


def warning_only(run, captures, label):
    """Committed Save whose only notice is a native warning (no restart copy).

    The warning modal is dismissed like the restart notice and closes Settings.
    """
    observed = wait_settings(
        run,
        lambda value: value['restartVisible'] and value['restartFocused'],
        label + ': warning modal',
    )
    if observed['restartCopyVisible'] or not observed['warningVisible'] or not observed['saved']:
        raise ValueError('Expected a warning-only modal: ' + label)
    dismiss_restart(run, captures, label)


def restart_scenario(run, captures):
    before = run.http('/identity')
    path = run.root / 'config/settings-v3.json'
    original = path.read_bytes()
    run.command({'type': 'settings', 'action': 'restartChange'})
    run.command({'type': 'settings', 'action': 'cancel'})
    no_restart(run, 'cancel startup draft', lambda value: value['editsCancelled'])
    if path.read_bytes() != original:
        raise ValueError('Cancel wrote startup draft')
    run.command({'type': 'settings', 'action': 'restartChange'})
    run.command({'type': 'settings', 'action': 'restartRestore'})
    run.command({'type': 'settings', 'action': 'save'})
    no_restart(run, 'edit and revert')  # Clean Save closes Settings; reopened.
    run.command({'type': 'settings', 'action': 'restartChange'})
    os.utime(path, None)
    run.command({'type': 'settings', 'action': 'save'})
    no_restart(
        run, 'stale startup Save', lambda value: value['keysRejected'], closes=False
    )  # Refusal keeps Settings open.
    run.command({'type': 'settings', 'action': 'cancel'})
    no_restart(run, 'cancel stale startup draft', lambda value: value['editsCancelled'])
    run.command({'type': 'settings', 'action': 'restartChange'})
    run.command({'type': 'settings', 'action': 'save'})
    dismiss_restart(run, captures, 'startup-only', escape=True)
    captures.append(
        {
            'scenario': 'startup-only-dismissed-result',
            **run.command({'type': 'settings', 'action': 'captureLive'}),
        }
    )
    run.command({'type': 'settings', 'action': 'save'})
    # Already-pending startup fields are a warning (no new restart notice).
    warning_only(run, captures, 'repeated-save-pending-startup')
    run.command({'type': 'settings', 'action': 'restartRestore'})
    run.command({'type': 'settings', 'action': 'save'})
    no_restart(run, 'restore active effective startup')
    after = run.http('/identity')
    if any(before[key] != after[key] for key in ['pid', 'backendPid', 'origin', 'database']):
        raise ValueError('Restart notice or dismissal changed running backend')
    return {
        'startupOnly': True,
        'cancel': True,
        'editRevert': True,
        'staleRefused': True,
        'repeatedNoModal': True,
        'restoreActiveNoModal': True,
        'tabEscapeFocus': True,
        'noAppControl': True,
    }


def prepare_named_settings(run):
    """Exact authored old v3 input, never normal settings or caller metadata."""
    initial = json.loads((run.root / 'config/settings-v2.json').read_text())
    models = [
        ('openai', 'gpt-6-luna'),
        ('deepseek', 'deepseek-flash'),
        ('ollama', 'qwen3.5:4b'),
        ('openrouter', 'nvidia/nemotron-3.5-lightning:free'),
    ]
    named = {
        **initial,
        'version': 3,
        'chatCatalog': {
            'version': 1,
            'defaultEntryId': 'entry_legacy_ollama',
            'entries': [
                dict(
                    id='entry_legacy_' + provider,
                    provider=provider,
                    modelId=model,
                    displayName='Synthetic model',
                )
                for provider, model in models
            ],
        },
    }
    private_json(run.root / 'config/settings-v3.json', named)
    return (run.root / 'config/settings-v3.json').read_bytes()


def verify_id_labels(value):
    for option in value['options']:
        if option['label'] != option['provider'] + ' / ' + option['modelId']:
            raise ValueError('Legacy alias affected API presentation')


def live_scenario(run, captures, fixture=None):
    before = run.http('/identity')
    if not isinstance(before.get('backendPid'), int):
        raise ValueError('Exact owned backend PID required')
    model_settings(run, 'entry_legacy_ollama', write=True)
    observations = []
    conversations = [str(uuid.uuid4()), str(uuid.uuid4())]
    if fixture:
        fixture.begin(run, conversations[0])
    captured_work = None
    for action in ['liveCatalog', 'liveRotate', 'liveClear', 'liveEmpty']:
        run.command({'type': 'settings', 'action': action})
        run.command({'type': 'settings', 'action': 'save'})
        observed = wait_settings(
            run, lambda value: value['liveApplied'], 'exact native live ack: ' + action
        )
        if action == 'liveCatalog' and observed['pendingRestart']:
            raise ValueError('Live-only Save falsely reports unrelated pending restart')
        if action == 'liveRotate':
            dismiss_restart(run, captures, 'mixed-live-startup')
            run.command({'type': 'settings', 'action': 'save'})
            warning_only(run, captures, 'repeated-mixed-pending')
        elif observed.get('restartCopyVisible'):
            raise ValueError('Live-only Save prompted for old unrelated pending startup state')
        elif observed['restartVisible']:
            # Old startup-only change remains pending: a warning, never restart copy.
            if action == 'liveCatalog' or not observed['pendingRestart']:
                raise ValueError('Warning modal without an old pending startup state')
            warning_only(run, captures, action + '-pending-startup')
        else:
            reopen(run, action + ' clean Save')
        active = model_settings(run)
        verify_id_labels(active)
        saved = json.loads((run.root / 'config/settings-v3.json').read_text())
        if any(
            entry.get('displayName') != 'Synthetic model'
            for entry in saved['chatCatalog']['entries']
        ):
            raise ValueError('Live ID edits lost inert legacy metadata')
        if action in ['liveCatalog', 'liveRotate']:
            suffix = 'one' if action == 'liveCatalog' else 'two'
            if saved['keys'] != {
                slot: 'T0257-synthetic-' + slot + '-' + suffix
                for slot in [
                    'OPENAI_API_KEY',
                    'DEEPSEEK_API_KEY',
                    'OPENROUTER_API_KEY',
                    'ANTHROPIC_API_KEY',
                ]
            }:
                raise ValueError('Synthetic complete-key projection mismatch')
            if not all(option['available'] for option in active['options']):
                raise ValueError(
                    'New fixed synthetic credentials not visible to compiled Next route'
                )
            if active['selected'] != 'entry_legacy_ollama' or not active['available']:
                raise ValueError('Native catalog change rewrote the explicit choice')
            if (
                next(option for option in active['options'] if option['provider'] == 'openai')[
                    'modelId'
                ]
                != 'Synthetic/Live:one'
            ):
                raise ValueError('Compiled Next route retained startup catalog')
            if action == 'liveRotate':
                if (
                    not observed['pendingRestart']
                    or saved['fields']['MEMORY_EMBEDDING_DIMS'] != '2048'
                ):
                    raise ValueError('Mixed restart-only settings feedback missing')
                model_settings(run, 'entry_legacy_openai', write=True)
        else:
            if (
                saved['keys']
                or saved['chatCatalog']['defaultEntryId'] is not None
                or active['available']
                or active['selected'] != 'entry_legacy_openai'
            ):
                raise ValueError(
                    'Clear/deletion silently retained keys/default or remapped preference'
                )
            if action == 'liveClear' and (
                len(active['options']) != 3
                or any(
                    option['available']
                    for option in active['options']
                    if option['provider'] != 'ollama'
                )
            ):
                raise ValueError('Cleared cloud credentials remained eligible')
            if action == 'liveEmpty' and active['options']:
                raise ValueError('Explicit empty catalog not active')
        if fixture and action == 'liveCatalog':
            captured_work = fixture.finish(run, conversations[1])
        after = run.http('/identity')
        if any(before[key] != after[key] for key in ['pid', 'backendPid', 'origin', 'database']):
            raise ValueError('Live Save restarted/switched owned backend')
        captures.append(
            {
                'scenario': action + '-acknowledged-feedback',
                **run.command({'type': 'settings', 'action': 'captureLive'}),
            }
        )
        observations.append(
            {
                'preset': action,
                'liveApplied': True,
                'pendingRestart': observed['pendingRestart'],
                'backendPidUnchanged': True,
                'compiledNextUptake': True,
            }
        )
        if captured_work and action == 'liveCatalog':
            observations[-1]['capturedWork'] = {
                **captured_work,
                'taskCreatedConversations': conversations,
                'cleanup': 'authored disposable copy only; deferred to task-scratch expiry',
            }
    run.command({'type': 'settings', 'action': 'stopBackend'})
    run.command({'type': 'settings', 'action': 'save'})
    # Live fields cannot apply without a backend: a warning, never a hidden start.
    wait_settings(
        run,
        lambda value: value['savedUnapplied'] and value['warningVisible'],
        'backend absent unchanged: warning modal, no hidden start',
    )
    warning_only(run, captures, 'backend-absent-unapplied')
    run.command({'type': 'settings', 'action': 'restartRestore'})
    run.command({'type': 'settings', 'action': 'save'})
    dismiss_restart(run, captures, 'absent-backend-changed-startup')
    if run.http('/identity')['backendPid'] is not None:
        raise ValueError('Save unexpectedly started a backend')
    return observations


def verify_catalog(catalog):
    providers = ['openai', 'deepseek', 'ollama', 'openrouter']
    if (
        set(catalog) != {'version', 'entries', 'defaultEntryId'}
        or catalog['version'] != 1
        or catalog['defaultEntryId'] is not None
        or len(catalog['entries']) != 8
    ):
        raise ValueError('Not exact synthetic catalog')
    ids = set()
    for index, entry in enumerate(catalog['entries']):
        provider = providers[index % 4]
        first = index < 4
        expected = {
            'id': entry['id'],
            'provider': provider,
            'modelId': f'synthetic/{provider}:' + ('Case' if first else 'Second'),
        }
        if first:
            expected['displayName'] = 'Synthetic model'
        if (
            entry != expected
            or entry['id'] in ids
            or (first and entry['id'] != f'entry_legacy_{provider}')
            or (
                not first
                and not re.fullmatch(
                    r'entry_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',
                    entry['id'],
                )
            )
        ):
            raise ValueError('Synthetic catalog identity/order/content changed')
        ids.add(entry['id'])


def verify_choice_catalog(saved):
    verify_catalog(saved['chatCatalog'])
    if saved['selectionCompatibility']['catalog']['defaultEntryId'] != 'entry_legacy_ollama':
        raise ValueError('Prior exact default compatibility lost before Trainer restart')


def capture_garmin(run, captures, scenario):
    for action, size in [('captureWide', 'wide'), ('captureNarrow', 'narrow')]:
        captures.append(
            {
                'scenario': scenario + '-' + size,
                **run.command({'type': 'settings', 'action': action}),
            }
        )


def verify_keys(keys, edited=False):
    expected = (
        {'OPENAI_API_KEY': 'synthetic-openai-replacement'}
        if edited
        else {
            'OPENAI_API_KEY': 'synthetic-openai-original',
            'DEEPSEEK_API_KEY': 'synthetic-deepseek-original',
        }
    )
    if keys != expected:
        raise ValueError('Synthetic provider persistence contract failed')


def capture_providers(run, captures, scenario):
    for viewport in ['wide', 'narrow']:
        run.command({'type': 'settings', 'action': 'catalog' + viewport.title()})
        for provider in ['Openai', 'Deepseek', 'Ollama', 'Openrouter']:
            captures.append(
                {
                    'scenario': scenario + '-' + viewport + '-' + provider.lower(),
                    **run.command({'type': 'settings', 'action': 'capture' + provider}),
                }
            )


def verify_empty_restart(run, captures, binary, live_settings):
    # catalogEmpty is a finite eight-row exercise, not an idempotent clear API.
    # The live scenario already removed every row and explicitly restarted it.
    if not live_settings:
        run.command({'type': 'settings', 'action': 'catalogEmpty'})
        wait_settings(
            run,
            lambda o: o['emptyCatalog'] and o['catalogWithoutDefaults'],
            'all rows removable without default reassignment',
        )
        run.command({'type': 'settings', 'action': 'save'})
        wait_settings(run, lambda o: o['liveApplied'], 'empty catalog saved and acknowledged')
        reopen(run, 'empty catalog Save')
        for viewport in ['wide', 'narrow']:
            run.command({'type': 'settings', 'action': 'catalog' + viewport.title()})
            captures.append(
                {
                    'scenario': 'empty-catalog-' + viewport,
                    **run.command({'type': 'settings', 'action': 'captureOllama'}),
                }
            )
        run.command({'type': 'settings', 'action': 'close'})
        run.stop()
        run.start(binary)
        run.command({'type': 'settings', 'action': 'open'})
    wait_settings(
        run,
        lambda o: o['emptyCatalog'] and o['catalogWithoutDefaults'],
        'empty catalog survives owned restart',
    )
    choice = model_settings(run)
    expected = 'entry_legacy_openai' if live_settings else 'entry_legacy_ollama'
    if choice['selected'] != expected or choice['available'] or choice['options']:
        raise ValueError('Removed choice retargeted Trainer or empty catalog did not persist')


def dependency_settings(run, captures, binary):
    for size in ('Wide', 'Narrow'):
        captures.append(
            {
                'scenario': 'blanket-notice-absent-' + size.lower(),
                **run.command({'type': 'settings', 'action': 'captureFooter' + size}),
            }
        )
    run.command({'type': 'settings', 'action': 'connect'})
    wait_settings(run, lambda o: o['formVisible'], 'optional Connect, no key entered')
    run.command({'type': 'settings', 'action': 'later'})
    run.command({'type': 'settings', 'action': 'cancel'})
    wait_settings(run, lambda o: o['ready'] and not o['formVisible'], 'cancel/reload')
    reopen(run, 'dependency Cancel')
    origin = run.http('/identity')['origin']
    run.command({'type': 'settings', 'action': 'save'})
    wait_settings(run, lambda o: o['liveApplied'], 'ordinary unchanged Save acknowledgment')
    reopen(run, 'dependency clean Save')
    if run.http('/identity')['origin'] != origin:
        raise ValueError('Save restarted backend')
    run.command({'type': 'settings', 'action': 'close'})
    run.stop()
    run.start(binary)
    run.command({'type': 'settings', 'action': 'open'})
    wait_settings(run, lambda o: o['ready'], 'saved Settings reload')
    run.command({'type': 'settings', 'action': 'stopBackend'})
    run.command({'type': 'settings', 'action': 'close'})
    run.command({'type': 'settings', 'action': 'open'})
    wait_settings(run, lambda o: o['ready'], 'native Settings without backend')
    stopped = run.http('/identity')
    if (
        stopped['runtimeReady']
        or stopped['backendPid'] is not None
        or listening(int(stopped['origin'].rsplit(':', 1)[1]))
    ):
        raise ValueError('Backend was not stopped')
    captures.append(
        {
            'scenario': 'backend-unavailable-native-settings',
            **run.command({'type': 'settings', 'action': 'captureFooterWide'}),
        }
    )


def chatgpt_presentation(run, captures):
    before = run.http('/identity')
    initial = wait_settings(
        run,
        lambda value: value['chatgptReady'] and not value['chatgptExercised'],
        'exact fictional ChatGPT metadata with no selection',
    )
    if not initial['privateActionsDenied']:
        raise ValueError('Presentation fixture gained private authority')
    for size in ['Wide', 'Narrow']:
        captures.append(
            {
                'scenario': 'chatgpt-unselected-' + size.lower(),
                **run.command({'type': 'settings', 'action': 'captureChatgpt' + size}),
            }
        )
    run.command({'type': 'settings', 'action': 'chatgptSwitch'})
    wait_settings(
        run,
        lambda value: value['chatgptReady'] and value['chatgptChoosing'],
        'retained registration selected before any authorization',
    )
    for scenario, action in [('retained-choice', None), ('new-registration-choice', 'chatgptNew')]:
        if action:
            selected = run.command({'type': 'settings', 'action': action})
            if not selected['chatgptChoosing'] or not selected['privateActionsDenied']:
                raise ValueError('New-registration choice escaped presentation boundary')
        for size in ['Wide', 'Narrow']:
            captures.append(
                {
                    'scenario': 'chatgpt-' + scenario + '-' + size.lower(),
                    **run.command({'type': 'settings', 'action': 'captureChatgpt' + size}),
                }
            )
    run.command({'type': 'settings', 'action': 'chatgptSwitchBack'})
    wait_settings(
        run,
        lambda value: value['chatgptReady'] and not value['chatgptChoosing'],
        'active fictional connection restored without authorization',
    )
    exercised = run.command({'type': 'settings', 'action': 'chatgptExercise'})
    if (
        not exercised['chatgptReady']
        or not exercised['chatgptExercised']
        or not exercised['privateActionsDenied']
    ):
        raise ValueError('ChatGPT single-connection or draft exercise failed')
    for size in ['Wide', 'Narrow']:
        captures.append(
            {
                'scenario': 'chatgpt-authored-account-draft-' + size.lower(),
                **run.command({'type': 'settings', 'action': 'captureChatgpt' + size}),
            }
        )
    captures.append(
        {
            'scenario': 'chatgpt-authored-batch-rows-narrow',
            **run.command({'type': 'settings', 'action': 'captureChatgptRowsNarrow'}),
        }
    )
    run.command({'type': 'settings', 'action': 'chatgptReset'})
    wait_settings(
        run,
        lambda value: value['chatgptReady'] and not value['chatgptExercised'],
        'ChatGPT draft removed before ordinary Save',
    )
    after = run.http('/identity')
    if any(before[key] != after[key] for key in ['pid', 'origin', 'database']):
        raise ValueError('ChatGPT presentation switched a backend or database')
    return {
        'fictionalMetadataOnly': True,
        'singleActiveConnection': True,
        'explicitSavedVersusNewChoice': True,
        'duplicateChoicesHidden': True,
        'noFirstModelSelection': True,
        'draftResetWithoutSave': True,
        'batchAddition': True,
        'duplicatePairsDisabled': True,
        'privateActionsDenied': True,
        'activeBackendUnchanged': True,
    }


@resources.invocation
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--input-file', required=True)
    parser.add_argument('--resources-ready', action='store_true')
    scenario = parser.add_mutually_exclusive_group()
    scenario.add_argument(
        '--dependency-guidance',
        action='store_true',
        help='Finite notice absence, normal keyless Save/reload and backend-unavailable Settings; no auth',
    )
    scenario.add_argument(
        '--live-settings',
        action='store_true',
        help='Finite synthetic live settings and task-owned local stream fixture; no real provider calls',
    )
    scenario.add_argument(
        '--chatgpt-presentation',
        action='store_true',
        help='Fixed secret-free fictional account/model presentation; no credential broker, auth, provider or usage-opening authority',
    )
    scenario.add_argument(
        '--provider-fields',
        action='store_true',
        help='Finite authored synthetic provider presence/edit/clear/stale-save scenario; no caller key input',
    )
    args = parser.parse_args()
    os.umask(0o077)
    scratch = canonical(args.scratch)
    scratch = resources.configure(scratch)
    selected = canonical(args.input_file)
    if selected.stat().st_mode & 0o077:
        raise ValueError('Private selection required')
    database = canonical(json.loads(selected.read_text())['database'])
    source = source_identity()
    run = Run(scratch, database, source, synthetic_provider_fields=args.provider_fields)
    observer = None
    fixture = None
    passed = False
    captures = []
    errors = []
    receipt = {
        'source': source,
        'scenario': 'populated-copy-keyless-native-Settings',
        'runId': run.id,
        'exclusions': 'Debug Settings only; geometry-preserving synthetic provider sections, not unmasked full-window/default/ordinary Settings, first-run Finish, real provider/auth or trusted OS input.',
        'resourceDisposition': resources.disposition(),
        'cleanup': 'Final owned-disposal receipt records online-copy removal or retention; settings/images/logs remain; no copy-back or primary mutation.',
    }
    try:
        binary = build(scratch, source, resources_ready=args.resources_ready)
        if args.live_settings:
            fixture = LiveProvider()  # Exclusive fixed loopback bind or fail; no daemon reuse.
            with open(
                run.root / 'live-provider',
                'x',
                opener=lambda path, flags: os.open(path, flags, 0o600),
            ) as marker:
                marker.write(run.id)
            authored = run.root / 'config/settings-v2.json'
            initial_fields = json.loads(authored.read_text())
            initial_fields['fields']['OLLAMA_BASE_URL'] = 'http://127.0.0.1:11435/v1'
            authored.write_text(json.dumps(initial_fields))
        if args.chatgpt_presentation:
            private_json(run.root / 'chatgpt-presentation.json', {'version': 1, 'runId': run.id})
        original_named = prepare_named_settings(run)
        observer = Observer(scratch)
        run.observer = observer
        run.start(binary)
        before = run.http('/identity')
        original_settings = (run.root / 'config/settings-v2.json').read_bytes()
        run.command({'type': 'settings', 'action': 'open'})
        initial = wait_settings(run, lambda o: o['ready'], 'initial setup ready')
        if (
            not initial['notConnected']
            or not initial['manualControlsAbsent']
            or initial['formVisible']
            or not initial['privateActionsDenied']
        ):
            raise ValueError('Initial Garmin settings state incorrect')
        if args.chatgpt_presentation:
            credential_owner = run.root / 'config/chatgpt-v1'
            if credential_owner.exists():
                raise ValueError('Keyless presentation created a credential owner')
            receipt['chatgptPresentation'] = chatgpt_presentation(run, captures)
            if credential_owner.exists():
                raise ValueError('Presentation gained a credential owner')
            receipt['chatgptPresentation']['noCredentialOwner'] = True
        if args.dependency_guidance:
            dependency_settings(run, captures, binary)
            if source_identity() != source:
                raise ValueError('Source changed during Settings smoke')
            receipt['dependencyGuidance'] = (
                'blanket notice absent, explicit optional Connect/later/cancel, ordinary Save/reload, native Settings with backend stopped'
            )
            passed = True
            return
        captures.append(
            {
                'scenario': 'concise-static-introduction',
                **run.command({'type': 'settings', 'action': 'captureIntro'}),
            }
        )
        captures.append(
            {
                'scenario': 'expanded-static-privacy-disclosure',
                **run.command({'type': 'settings', 'action': 'capturePrivacy'}),
            }
        )
        capture_garmin(run, captures, 'not-connected-back-hidden')
        run.command({'type': 'settings', 'action': 'connect'})
        wait_settings(
            run, lambda o: o['formVisible'], 'Connect reveals private key control, no key entered'
        )
        capture_garmin(run, captures, 'connect-key-control-empty')
        run.command({'type': 'settings', 'action': 'later'})
        wait_settings(
            run,
            lambda o: not o['formVisible'] and o['notConnected'],
            'Back closes key control without saving',
        )
        capture_garmin(run, captures, 'back-closed')
        run.command({'type': 'settings', 'action': 'connect'})
        wait_settings(run, lambda o: o['formVisible'], 'repeated Connect opens form')
        run.command({'type': 'settings', 'action': 'later'})
        wait_settings(
            run, lambda o: not o['formVisible'] and o['notConnected'], 'repeated Back closes form'
        )
        run.command({'type': 'settings', 'action': 'cancel'})
        wait_settings(
            run,
            lambda o: o['editsCancelled'] and not o['formVisible'],
            'Cancel reconciles saved state',
        )
        reopen(run, 'Cancel')
        if not args.live_settings:
            exercised = run.command({'type': 'settings', 'action': 'catalogExercise'})
            if (
                not exercised['catalogReady']
                or not exercised['catalogExercised']
                or not exercised['catalogWithoutDefaults']
            ):
                raise ValueError('Grouped catalog exercise incomplete')
            capture_providers(
                run, captures, 'configured-fields' if args.provider_fields else 'grouped'
            )
        if args.provider_fields:
            if not initial['keysReady']:
                raise ValueError('Synthetic initial key metadata missing')
            run.command({'type': 'settings', 'action': 'keysExercise'})
            wait_settings(run, lambda o: o['keysEdited'], 'pending replacement/removal')
            capture_providers(run, captures, 'pending-fields')
            run.command({'type': 'settings', 'action': 'cancel'})
            wait_settings(
                run,
                lambda o: o['editsCancelled'] and o['keysReady'],
                'cancel restores presence without writing',
            )
            reopen(run, 'provider-field Cancel')
            if (run.root / 'config/settings-v2.json').read_bytes() != original_settings:
                raise ValueError('Cancel wrote provider state')
            run.command({'type': 'settings', 'action': 'catalogExercise'})
            run.command({'type': 'settings', 'action': 'keysExercise'})
            # Same bytes, changed metadata revision: native must reject this stale form.
            os.utime(run.root / 'config/settings-v3.json', None)
            run.command({'type': 'settings', 'action': 'save'})
            wait_settings(
                run,
                lambda o: o['keysRejected'] and o['keysReady'],
                'stale Save refuses and clears replacement',
            )
            stays_open(run, 'stale provider-field Save')
            if (run.root / 'config/settings-v2.json').read_bytes() != original_settings or (
                run.root / 'config/settings-v3.json'
            ).read_bytes() != original_named:
                raise ValueError('Stale Save published settings')
            run.command({'type': 'settings', 'action': 'keysExercise'})
        run.command({'type': 'settings', 'action': 'save'})
        wait_settings(
            run, lambda o: o['liveApplied'], 'native Save committed and live fields acknowledged'
        )
        reopen(run, 'ordinary Save')
        after = run.http('/identity')
        if any(before[key] != after[key] for key in ['pid', 'origin', 'database']):
            raise ValueError('Ordinary Save switched active backend or DB')
        saved = json.loads((run.root / 'config/settings-v3.json').read_text())
        if (
            saved['version'] != 3
            or (run.root / 'config/settings-v2.json').read_bytes() != original_settings
            or (run.root / 'config/settings-v3-before-single-choice.json').read_bytes()
            != original_named
        ):
            raise ValueError('Save did not retain original v2 and named v3 settings')
        verify_id_labels(model_settings(run))
        if args.live_settings:
            if (
                len(saved['chatCatalog']['entries']) != 4
                or saved['chatCatalog']['defaultEntryId'] is not None
                or saved['selectionCompatibility']['catalog']['defaultEntryId']
                != 'entry_legacy_ollama'
            ):
                raise ValueError(
                    'Live scenario lost the no-default catalog or preserved prior compatibility'
                )
        else:
            verify_choice_catalog(saved)
        if args.provider_fields:
            verify_keys(saved['keys'], edited=True)
        if (
            (not args.provider_fields and saved['keys'])
            or saved['fields']['DATABASE_PATH'] != str(run.database)
            or saved['fields']['AI_PROVIDER'] != 'ollama'
            or saved.get('garminApiKey')
            or saved['fields'].get('GARMIN_MCP_TOKEN_DIR')
        ):
            raise ValueError('Saved settings escaped keyless copy scope')
        if args.live_settings:
            receipt['restartModal'] = restart_scenario(run, captures)
            receipt['liveSettings'] = live_scenario(run, captures, fixture)
            saved = json.loads((run.root / 'config/settings-v3.json').read_text())
        run.command({'type': 'settings', 'action': 'close'})
        run.stop()
        run.start(binary)
        run.command({'type': 'settings', 'action': 'open'})
        no_restart(
            run,
            'saved grouped identities survive exact-scope restart without spontaneous modal',
            lambda o: (
                o['ready']
                and (args.live_settings or o['catalogReady'])
                and o['notConnected']
                and o['manualControlsAbsent']
                and not o['formVisible']
            ),
            closes=None,
        )
        if json.loads((run.root / 'config/settings-v3.json').read_text()) != saved:
            raise ValueError('Saved catalog/fields/keys changed across restart')
        verify_id_labels(model_settings(run))
        if source_identity() != source:
            raise ValueError('Source changed during Settings smoke')
        captures.append(
            {
                'scenario': 'concise-introduction-after-save-restart',
                **run.command({'type': 'settings', 'action': 'captureIntro'}),
            }
        )
        capture_garmin(run, captures, 'saved-reloaded-not-connected')
        if args.provider_fields:
            capture_providers(run, captures, 'saved-restarted-fields')
        verify_empty_restart(run, captures, binary, args.live_settings)
        receipt.update(
            legacyNamedSettingsPreserved=True,
            idOnlyLabels=True,
            connectLater=True,
            cancel=True,
            groupedCatalog=not args.live_settings,
            exactSavedIdentities=True,
            noDefaultControls=True,
            emptyCatalogSavedReloaded=True,
            oldDefaultRemovalRetainsUnavailableIdentity=True,
            activeBackendUnchanged=True,
            restart=True,
            syntheticProviderFields=args.provider_fields,
            staleSaveRefused=args.provider_fields,
        )
        passed = True
    finally:
        with resources.preserve_failure():
            try:
                run.stop()
            except Exception as error:
                errors.append(type(error).__name__)
            if fixture:
                receipt['syntheticProvider'] = {
                    'models': fixture.models,
                    'responses': fixture.observations,
                    'taskCreatedConversations': fixture.conversations,
                }
                try:
                    fixture.stop()
                    receipt['syntheticProviderStopped'] = True
                except Exception as error:
                    errors.append(type(error).__name__)
            if observer:
                try:
                    receipt['noninterference'] = observer.stop(run.pids)
                except Exception as error:
                    errors.append(type(error).__name__)
            with contextlib.closing(readonly(database)) as original:
                receipt['originalUnchanged'] = fingerprint(original) == run.original
            receipt.update(
                passed=passed and not errors and receipt['originalUnchanged'],
                shutdownErrors=errors,
                captures=captures,
                run=str(run.root),
            )
            path = scratch / ('settings-receipt-' + str(uuid.uuid4()) + '.json')
            private_json(path, receipt)
            print(json.dumps({'passed': receipt['passed'], 'receipt': str(path), 'runId': run.id}))
            if not receipt['passed']:
                raise RuntimeError(
                    'Settings smoke failed; retained evidence, no automatic mutation replay'
                )


if __name__ == '__main__':

    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned Settings smoke interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    main()
