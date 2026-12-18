"""Finite authored weekly KPI/Progress proof in an isolated ordinary artifact."""

import argparse
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import time
import uuid
import smoke_resources as resources
from native_smoke import (
    REPO,
    Observer,
    canonical,
    fingerprint,
    private_json,
    readonly,
    source_identity,
)
from ordinary_smoke import OrdinaryRun, private_directory
from ordinary_identity import inventory_hash
from release_artifact import candidate_preparation
from release_smoke import audit
from chat_smoke import api


def saved_hash(database):
    with contextlib.closing(readonly(database)) as db:
        rows = db.execute(
            'select week_start,state_json from weekly_kpi order by week_start'
        ).fetchall()
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def current_week():
    today = datetime.date.today()
    return (today - datetime.timedelta(days=today.weekday())).isoformat()


def storage_error_proof(run):
    week = current_week()
    failure = json.loads(api(run, 'GET', '/api/weekly?weekStart=' + week, expected_status=503))
    if failure.get('detail', {}).get(
        'reason'
    ) != 'weekly_stored_json_invalid' or 'T0402-authored-parse-sentinel' in json.dumps(failure):
        raise ValueError('Weekly storage error missing its safe reason or leaked fixture content')
    run.command({'type': 'setViewport', 'preset': 'wide'})
    run.command({'type': 'click', 'target': 'Plan'})
    for _ in range(20):
        observed = run.command({'type': 'weeklyKpis', 'action': 'observe'})
        if observed.get('storageErrorVisible'):
            break
        time.sleep(0.25)
    else:
        raise ValueError('Persisted Weekly failure was not visible in the native Plan pane')
    capture = run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': 'wide'})
    with contextlib.closing(readonly(run.database)) as db:
        saved = db.execute(
            'select document_json from weekly_artifact where week_start=?', (week,)
        ).fetchone()
    if saved != ('{T0402-authored-parse-sentinel',):
        raise ValueError('Weekly failure rewrote the authored input')
    return capture


def measured(database, week):
    with contextlib.closing(readonly(database)) as db:
        row = db.execute(
            'select state_json from weekly_kpi_measurement where week_start=?', (week,)
        ).fetchone()
    return json.loads(row[0]) if row else None


def refresh_proof(run, week, automatic=False):
    """One Refresh publishes both authored weeks; reviewed KPI bytes stay unchanged."""
    previous = (datetime.date.fromisoformat(week) - datetime.timedelta(days=7)).isoformat()
    expected = {week: {'count': 2, 'duration': 150}, previous: {'count': 1, 'duration': 108}}
    if any(measured(run.database, target) is not None for target in expected):
        raise ValueError('Authored seed must not contain a stored measurement')
    before = saved_hash(run.database)
    run.command({'type': 'setViewport', 'preset': 'wide'})
    run.command({'type': 'weeklyKpis', 'action': 'progress'})
    wait_kpis(run, True)
    run.command({'type': 'weeklyKpis', 'action': 'refresh'})
    deadline = time.monotonic() + 15
    states = {}
    while time.monotonic() < deadline:
        states = {target: measured(run.database, target) for target in expected}
        if all(states.values()):
            break
        time.sleep(0.2)
    for target, values in expected.items():
        success = (states.get(target) or {}).get('concepts', {}).get('authored-sessions', {}).get(
            'success'
        ) or {}
        if (
            success.get('values') != values
            or success.get('status') != 'measured'
            or success.get('recipeVersion') != 1
        ):
            raise ValueError(f'Refresh did not publish the authored measured actuals for {target}')
    if saved_hash(run.database) != before:
        raise ValueError('Refresh changed reviewed KPI state')
    wait_kpis(run, True)
    if automatic:
        points = json.loads(api(run, 'GET', '/api/weekly?weekStart=' + week + '&timeZone=UTC'))[
            'kpis'
        ]['points']
        if (
            points['total'] != 92.5
            or points['available'] != 100
            or points['percentage'] != 92.5
            or not points['partial']
            or not points['automatic']
            or not points['provisional']
        ):
            raise ValueError('Shared automatic mixed total failed')
        if [(point['source'], point['amount']) for point in points['tracks']] != [
            ('reviewed', 50),
            ('automatic', 30),
            ('automatic', 0),
            ('unavailable', None),
        ]:
            raise ValueError('Reviewed precedence/automatic per-track points failed')
        outing = (measured(run.database, week) or {}).get('concepts', {}).get(
            'authored-outing', {}
        ).get('success') or {}
        if outing.get('values') != {'longest': None} or outing.get('status') != 'measured':
            raise ValueError('Complete empty outing measurement missing')
    captures = []
    for preset in ['wide', 'narrow']:
        run.command({'type': 'setViewport', 'preset': preset})
        wait_kpis(run, True)
        for edge in ['frame', 'middle']:
            observed = run.command({'type': 'weeklyKpis', 'action': edge})
            image = run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': preset})
            captures.append(
                {
                    'view': 'refreshed',
                    'preset': preset,
                    'edge': edge,
                    'observation': observed,
                    **image,
                }
            )
            if not (
                observed['contained']
                and observed['allCharts']
                and observed['chartsSized']
                and observed['rangeCorrect']
            ):
                raise ValueError(
                    'Refreshed Progress geometry/all-chart proof failed; inspect retained capture'
                )
    run.command({'type': 'setViewport', 'preset': 'wide'})
    run.command({'type': 'weeklyKpis', 'action': 'current'})
    wait_kpis(run)
    for preset in ['wide', 'narrow']:
        run.command({'type': 'setViewport', 'preset': preset})
        wait_kpis(run)
        for edge in ['frame', 'notes'] if automatic and preset == 'narrow' else ['frame']:
            observed = run.command({'type': 'weeklyKpis', 'action': edge})
            image = run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': preset})
            captures.append(
                {
                    'view': 'refreshed-grid',
                    'preset': preset,
                    'edge': edge,
                    'observation': observed,
                    **image,
                }
            )
            if not (observed['contained'] and observed['notesCorrect']):
                raise ValueError(
                    'Refreshed grid geometry/notes proof failed; inspect retained capture'
                )
    run.command({'type': 'setViewport', 'preset': 'wide'})
    return captures, {'recipeVersion': 1, 'weeks': expected, 'reviewedKpisUnchanged': True}


def wait_kpis(run, progress=False):
    deadline = time.monotonic() + 8
    value = None
    while time.monotonic() < deadline:
        value = run.command({'type': 'weeklyKpis', 'action': 'observe'})
        if value['ready'] and value['progress'] == progress:
            return value
        time.sleep(0.1)
    private_json(run.root / ('kpi-failure-' + str(uuid.uuid4()) + '.json'), {'observation': value})
    raise TimeoutError('Weekly KPI rendered readiness')


def enter_weekly(run):
    run.command({'type': 'click', 'target': 'Plan'})
    return wait_kpis(run)


def continuity_proof(run, week):
    """T0407: an earlier week saved under a differently qualified meaning of the
    same concept/key/kind/unit joins the same Progress series with its own target."""
    earlier = (datetime.date.fromisoformat(week) - datetime.timedelta(days=21)).isoformat()
    progress = json.loads(
        api(
            run,
            'GET',
            '/api/weekly?view=progress&from=' + earlier + '&through=' + week + '&timeZone=UTC',
        )
    )
    meanings = {}
    for entry in progress['weeks']:
        kpis = entry['kpis']
        selected = next((s for s in kpis['sets'] if s['id'] == kpis.get('latestPlanSetId')), None)
        if selected:
            track = selected['items'][0]['tracks'][0]
            meanings[entry['weekStart']] = (track['key'], track['unit'], track['meaning'])
    if (
        meanings.get(earlier, (None, None, None))[:2] != ('count', 'sessions')
        or meanings[earlier][2] == meanings.get(week, (None, None, None))[2]
    ):
        raise ValueError('Authored earlier meaning for Progress continuity missing')
    return {'week': earlier, 'meaning': meanings[earlier][2], 'currentMeaning': meanings[week][2]}


def scenario(run, automatic=False, refresh_only=False, no_upcoming=False):
    captures = []
    observed = enter_weekly(run)
    if refresh_only:
        return captures
    if no_upcoming:
        run.command({'type': 'setViewport', 'preset': 'wide'})
        wait_kpis(run)
        view = run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': 'wide'})
        return [{'label': 'next-week-absent', 'capture': view}]
    if (not automatic and not observed['aboveHundred']) or not observed['unknown']:
        raise ValueError('Saved above100/unknown facts missing')
    for view in [
        'current',
        'next',
        'previous',
        'progress',
        'oneMonth',
        'threeMonths',
        'twelveMonths',
    ]:
        progress_view = view in ['progress', 'oneMonth', 'threeMonths', 'twelveMonths']
        if view != 'current':
            run.command({'type': 'weeklyKpis', 'action': view})
            wait_kpis(run, progress_view)
        presets = (
            ['wide', 'narrow', 'wide-short', 'narrow-short', 'wide', 'narrow']
            if view == 'progress'
            else ['wide', 'narrow']
        )
        for index, preset in enumerate(presets):
            run.command({'type': 'setViewport', 'preset': preset})
            wait_kpis(run, progress_view)
            edges = (
                ['bottom']
                if progress_view and index >= 4
                else ['frame', 'middle', 'bottom']
                if progress_view
                else ['frame', 'notes']
            )
            for edge in edges:
                observed = run.command({'type': 'weeklyKpis', 'action': edge})
                image = run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': preset})
                captures.append(
                    {'view': view, 'preset': preset, 'edge': edge, 'observation': observed, **image}
                )
                valid = observed['contained'] and (
                    observed['allCharts']
                    and observed['chartsSized']
                    and observed['rangeCorrect']
                    and observed['gaps']
                    and observed['continuity']
                    if progress_view
                    else observed['notesCorrect']
                )
                if not valid or (edge == 'bottom' and not observed['bottomVisible']):
                    raise ValueError(
                        'Weekly KPI geometry/notes/all-chart/bottom proof failed; inspect retained capture'
                    )
    run.command({'type': 'setViewport', 'preset': 'wide'})
    run.command({'type': 'weeklyKpis', 'action': 'current'})
    wait_kpis(run)
    run.command({'type': 'weeklyKpis', 'action': 'progress'})
    wait_kpis(run, True)
    run.command({'type': 'click', 'target': 'Back to chat'})
    run.wait(lambda value: value['view'] == 'Trainer', 'Trainer before weekly reentry')
    run.command({'type': 'click', 'target': 'Plan'})
    wait_kpis(run)
    return captures


def comparison_proof(run, receipt):
    def weekly(action):
        return run.command({'type': 'weeklyKpis', 'action': action})

    def compare():
        weekly('compareOpen')
        weekly('compareRun')
        deadline = time.monotonic() + 24
        while time.monotonic() < deadline:
            if weekly('observe')['comparisonExpected']:
                return
            time.sleep(0.1)
        raise ValueError('Authored scores, gaps or dashed series missing from native Progress')

    def assert_saved(observation):
        if observation['comparisonVisible'] or not observation['comparisonOriginal']:
            raise ValueError('Saved achievement did not remain alone and unchanged')

    def saved_data():
        with contextlib.closing(readonly(run.database)) as db:
            return fingerprint(db)

    run.command({'type': 'setViewport', 'preset': 'wide'})
    enter_weekly(run)
    weekly('progress')
    assert_saved(wait_kpis(run, True))
    before = saved_data()
    compare()
    for preset in ['wide', 'narrow']:
        run.command({'type': 'setViewport', 'preset': preset})
        for edge in ['frame', 'compareChart']:
            observed = weekly(edge)
            receipt['captures'].append(
                {
                    'view': 'comparison',
                    'preset': preset,
                    'edge': edge,
                    'observation': observed,
                    **run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': preset}),
                }
            )
            if not (
                observed['comparisonExpected']
                and observed['comparisonOriginal']
                and observed['contained']
                and observed['chartsSized']
            ) or (edge == 'compareChart' and observed['paneScrollTop'] <= 0):
                raise ValueError(
                    'Authored comparison scores or layout missing; inspect the retained capture'
                )
    if not weekly('compareDetails')['comparisonDetails']:
        raise ValueError('Expandable comparison status/details unavailable')
    assert_saved(weekly('compareClear'))
    compare()
    weekly('oneMonth')
    assert_saved(wait_kpis(run, True))
    if saved_data() != before:
        raise ValueError('Comparison or its navigation changed owned application data')
    run.stop()
    run.start(run.binary)
    run.command({'type': 'setViewport', 'preset': 'wide'})
    enter_weekly(run)
    weekly('progress')
    assert_saved(wait_kpis(run, True))
    if saved_data() != before or run.pids[-1] == run.pids[-2]:
        raise ValueError('Original scores and application data were not preserved on fresh boot')
    receipt['comparison'] = {
        'savedPrevious': '0 / 100',
        'comparedPrevious': '30 / 100, partial',
        'withoutSavedScore': '15 / 100, partial',
        'knownEmpty': '0 / 100, partial',
        'noEvidence': 'unknown',
        'detailsClearPeriodAndRestart': 'passed',
        'applicationDataUnchanged': True,
    }


@resources.invocation
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--bundle', required=True)
    parser.add_argument(
        '--release-record',
        type=Path,
        help='Selected final DMG record; original bundle admission remains required',
    )
    parser.add_argument(
        '--automatic-points',
        action='store_true',
        help='Finite mixed reviewed/automatic fixture; source KPI bytes remain unchanged by refresh',
    )
    parser.add_argument(
        '--refresh-only',
        action='store_true',
        help='Risk-selected actual two-week refresh/grid proof; omits full historical/period presentation',
    )
    parser.add_argument(
        '--no-upcoming',
        action='store_true',
        help='Next week has no saved plan: the Next week tab must be absent',
    )
    parser.add_argument(
        '--storage-error',
        action='store_true',
        help='Isolated Weekly malformed-document failure with unchanged persisted bytes',
    )
    parser.add_argument(
        '--comparison',
        action='store_true',
        help='Finite explicit historical comparison, wide/narrow captures, period/Clear and original preservation on reopen',
    )
    args = parser.parse_args()
    if args.comparison and (
        args.storage_error
        or args.automatic_points
        or args.refresh_only
        or args.no_upcoming
        or args.release_record
    ):
        parser.error('--comparison is a separate development scenario')
    if args.storage_error and (args.automatic_points or args.refresh_only):
        parser.error('--storage-error cannot be combined with another scenario')
    os.umask(0o077)
    scratch = private_directory(resources.configure(canonical(args.scratch)))
    bundle = canonical(args.bundle)
    source = source_identity()
    with candidate_preparation(REPO, bundle, source, scratch, args.release_record) as (
        bundle,
        verify_current,
        verified,
        inventory,
        release_record,
    ):
        allocation = resources.directory(
            resources.runtime_path(scratch / ('kpi-seed-' + str(uuid.uuid4())))
        )
        name = 'ci-seed-' + str(uuid.uuid4())
        subprocess.run(
            [
                'npm',
                'run',
                'ci:seed',
                '--',
                str(allocation),
                name,
                '--weekly-kpi-comparison'
                if args.comparison
                else '--weekly-auto-points'
                if args.automatic_points
                else '--weekly-kpis-no-upcoming'
                if args.no_upcoming
                else '--weekly-kpis',
            ],
            cwd=REPO,
            check=True,
            timeout=60,
        )
        database = allocation / name / 'synthetic.sqlite'
        resources.file_created(database)
        if args.storage_error:
            with contextlib.closing(sqlite3.connect(database)) as db, db:
                db.execute(
                    'insert into weekly_artifact(week_start,document_json) values(?,?) '
                    'on conflict(week_start) do update set document_json=excluded.document_json',
                    (current_week(), '{T0402-authored-parse-sentinel'),
                )
        run = OrdinaryRun(
            scratch,
            database,
            source,
            bundle,
            inventory,
            verified=verified,
            macos_metadata=bool(release_record),
        )
        run.before_start = verify_current
        expected = saved_hash(run.database)
        observer = None
        errors = []
        receipt = {
            'source': source,
            'scenario': 'T0337-two-week-measured-refresh-independent-points-preset-periods-real-pane-bottom',
            'artifactKind': 'ordinary',
            'releaseTransport': release_record,
            'artifactInventoryHash': inventory_hash(inventory),
            'passed': False,
            'run': str(run.root),
            'privateInputs': 'none; independently authored KPI state',
            'providerAndGarmin': 'not invoked',
            'limits': 'Actual isolated ordinary WebView; only exact authored/static KPI text revealed at actual geometry. One synthetic DOM Refresh click runs the real bounded recipe child on the run copy. Synthetic DOM input, not trusted input, real trainer/provider recipe writes or production migration.',
            'resourceDisposition': resources.disposition(),
        }
        try:
            observer = Observer(scratch, preparation_locked=True)
            run.observer = observer
            run.start(run.binary)
            if args.comparison:
                receipt['scenario'] = 'weekly-progress-readonly-current-plan-comparison'
                receipt['limits'] = (
                    'Owned ordinary WebView and authored SQLite copy; synthetic DOM actions and masked captures. '
                    'No trusted input, production migration, private inputs, provider or Garmin service proof.'
                )
                receipt['captures'] = []
                comparison_proof(run, receipt)
                if (
                    source_identity() != source
                    or audit(bundle) != inventory
                    or audit(run.bundle) != inventory
                ):
                    raise ValueError('Candidate/source changed during comparison scenario')
                receipt['passed'] = True
                return
            if args.storage_error:
                receipt['scenario'] = 'weekly-stored-document-json-failure'
                receipt['limits'] = (
                    'Actual isolated ordinary WebView on authored invalid SQLite document; exact safe message only, no real data or provider.'
                )
                receipt['captures'] = [storage_error_proof(run)]
                if (
                    source_identity() != source
                    or audit(bundle) != inventory
                    or audit(run.bundle) != inventory
                ):
                    raise ValueError('Candidate/source changed during storage error scenario')
                receipt['passed'] = True
                return
            receipt['automaticPoints'] = args.automatic_points
            receipt['scope'] = (
                'two-week-refresh-only'
                if args.refresh_only
                else 'full-weekly-presentation-and-refresh'
            )
            receipt['omitted'] = (
                ['historical/period presentation; no pass claimed'] if args.refresh_only else []
            )
            receipt['captures'] = scenario(
                run, args.automatic_points, args.refresh_only, args.no_upcoming
            )
            week = current_week()
            if not args.refresh_only:
                receipt['progressContinuity'] = continuity_proof(run, week)
            refreshed, receipt['refresh'] = refresh_proof(run, week, args.automatic_points)
            receipt['captures'] += refreshed
            expected = saved_hash(run.database)
            expected_measured = {
                target: measured(run.database, target) for target in receipt['refresh']['weeks']
            }
            run.command({'type': 'setViewport', 'preset': 'wide'})
            run.command({'type': 'click', 'target': 'Back to chat'})
            run.wait(
                lambda value: value['view'] == 'Trainer',
                'Trainer before owned Profile restart proof',
            )
            sentinel = run.profile_scenario(capture=False)
            run.verify_restart(run.binary, sentinel)
            run.command({'type': 'click', 'target': 'Close Profile & data'})
            run.command({'type': 'click', 'target': 'Plan'})
            wait_kpis(run)
            receipt['restartPersisted'] = saved_hash(run.database) == expected and all(
                measured(run.database, target) == state
                for target, state in expected_measured.items()
            )
            if (
                not receipt['restartPersisted']
                or source_identity() != source
                or audit(bundle) != inventory
                or audit(run.bundle) != inventory
            ):
                raise ValueError('KPI state/source/artifact changed during smoke')
            receipt['readOnlyViewsPreservedKpis'] = True
            receipt['passed'] = True
        finally:
            with resources.preserve_failure():
                try:
                    run.stop()
                except Exception as error:
                    errors.append(type(error).__name__ + ': owned shutdown failed')
                if observer:
                    try:
                        receipt['noninterference'] = observer.stop(run.pids)
                    except Exception as error:
                        errors.append(type(error).__name__ + ': observer failed')
                with contextlib.closing(readonly(database)) as original:
                    receipt['syntheticInputUnchanged'] = fingerprint(original) == run.original
                receipt['shutdownErrors'] = errors
                receipt['passed'] = (
                    receipt['passed'] and not errors and receipt['syntheticInputUnchanged']
                )
                path = scratch / ('kpi-receipt-' + str(uuid.uuid4()) + '.json')
                private_json(path, receipt)
                print(
                    json.dumps(
                        {
                            'passed': receipt['passed'],
                            'receipt': str(path),
                            'source': source,
                            'runId': run.id,
                        }
                    )
                )
                if not receipt['passed']:
                    raise RuntimeError('Weekly KPI smoke failed; evidence retained')


if __name__ == '__main__':

    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned weekly KPI smoke interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    main()
