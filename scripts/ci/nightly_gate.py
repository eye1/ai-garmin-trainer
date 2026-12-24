"""Bounded main-only metadata gate. A skip is not a successful native validation."""

import json
import os
import re
import sys
from datetime import datetime, timezone
from fnmatch import fnmatchcase
from urllib.request import Request, urlopen

WORKFLOW = 'nightly-macos.yml'
GATE_JOB = 'Linux change gate'
NATIVE_JOB = 'macOS native validation'
WINDOWS_WORKFLOW = 'nightly-windows.yml'
WINDOWS_WORKERS = {'tests / Contracts and JS/TS', 'tests / Resources and native'}
WINDOWS_JOBS = WINDOWS_WORKERS | {'tests', 'tests / Tests verdict', GATE_JOB}
WINDOWS_PATHS = (
    'src-tauri/**',
    'scripts/desktop/**',
    'scripts/ci/**',
    'scripts/comment-scanner.mjs',
    'scripts/migrate.ts',
    'scripts/validate-stages.mjs',
    '.github/workflows/windows*.yml',
    '.github/workflows/nightly-windows.yml',
    '.gitattributes',
    '.npmrc',
    'package.json',
    'package-lock.json',
    'next.config.*',
    'tsconfig*.json',
    'vitest.config.*',
    'src/lib/db/**',
    'src/lib/env*',
    'src/lib/diagnostics/failure-log.ts',
    'src/lib/local-data/activity-image*',
    'src/app/dashboard/**',
    'tests/desktop-platform.test.ts',
    'tests/desktop-runtime.test.ts',
    'tests/desktop-settings.test.ts',
    'tests/desktop-onboarding.test.ts',
    'tests/tool-runtime-ownership.test.ts',
    'tests/persistence-ownership.test.ts',
    'tests/activity-images.test.ts',
    'tests/chatgpt-oauth.test.mjs',
    'tests/ci-profiles.test.ts',
    'tests/schema-upgrade.test.ts',
    'tests/schema-upgrade-child.ts',
    'tests/windows-app-smoke.test.ts',
    'tests/native-smoke-dom.test.tsx',
    'tests/*-fixture.*',
    'tests/fixtures/**',
    'tests/__snapshots__/**',
    'tests/expected-quality-inputs.ts',
    'tests/jsdom-chart-size.ts',
    'tests/native-dialog-stub.ts',
    'tests/skip-disk-sync.ts',
    'tests/temp-directory.ts',
    'tests/test-timeouts.ts',
)
LIMIT = 20
SHA = re.compile(r'[0-9a-f]{40}')
RESULTS = {
    'success',
    'failure',
    'cancelled',
    'timed_out',
    'action_required',
    'startup_failure',
    'neutral',
}


def decide(runs, load_jobs, sha, current_id, truncated=False):
    if (
        not isinstance(sha, str)
        or not SHA.fullmatch(sha)
        or type(current_id) is not int
        or current_id <= 0
    ):
        raise ValueError('Invalid source/run identity')
    if not isinstance(runs, list) or len(runs) > LIMIT:
        raise ValueError('Invalid bounded history')
    ids = set()
    for run in runs:
        if not isinstance(run, dict) or type(run.get('id')) is not int or run['id'] in ids:
            raise ValueError('Malformed/duplicate workflow run')
        ids.add(run['id'])
    for run in sorted(runs, key=lambda item: item['id'], reverse=True):
        if run['id'] == current_id or run.get('status') != 'completed':
            continue
        if run.get('head_branch') != 'main' or run.get('event') not in (
            'schedule',
            'workflow_dispatch',
        ):
            raise ValueError('Unexpected nightly branch/event')
        previous = run.get('head_sha')
        if not isinstance(previous, str) or not SHA.fullmatch(previous):
            raise ValueError('Malformed prior source')
        jobs = load_jobs(run['id'])
        if (
            not isinstance(jobs, list)
            or len(jobs) > LIMIT
            or not all(isinstance(job, dict) for job in jobs)
        ):
            raise ValueError('Malformed bounded job history')
        gates = [job for job in jobs if job.get('name') == GATE_JOB]
        natives = [job for job in jobs if job.get('name') == NATIVE_JOB]
        if (
            len(gates) != 1
            or len(natives) > 1
            or any(job.get('name') not in (GATE_JOB, NATIVE_JOB) for job in jobs)
        ):
            raise ValueError('Expected exact nightly job identities')
        gate = gates[0]
        if gate.get('status') != 'completed':
            raise ValueError('Incomplete prior gate')
        if not natives:
            if gate.get('conclusion') in ('failure', 'cancelled', 'timed_out'):
                continue
            raise ValueError('Missing native decision')
        native = natives[0]
        if native.get('status') != 'completed':
            raise ValueError('Incomplete prior native job')
        result = native.get('conclusion')
        if result == 'skipped':
            if gate.get('conclusion') != 'success':
                continue
            baseline = 'carried unchanged skip (not a new pass)'
        elif result in RESULTS:
            runner = native.get('runner_id')
            if type(runner) is not int or runner < 0:
                raise ValueError('Unknown native allocation')
            if runner == 0:
                if result in ('cancelled', 'startup_failure'):
                    continue
                raise ValueError('Native outcome without allocation')
            if gate.get('conclusion') != 'success' or not native.get('started_at'):
                raise ValueError('Ambiguous native attempt')
            baseline = result
        else:
            raise ValueError('Unknown native outcome')
        if previous == sha:
            return (
                False,
                f'Unchanged main {sha}; prior run {run["id"]}: {baseline}. Retain prior outcomes; no retry or green relabeling.',
            )
        return True, f'Main changed since run {run["id"]}: {previous} -> {sha}; prior {baseline}.'
    if truncated:
        raise ValueError('No reliable baseline within bounded history')
    return True, 'Initial source: no prior allocated native attempt or carried decision.'


def is_windows_path(path):
    return any(fnmatchcase(path, pattern) for pattern in WINDOWS_PATHS)


def windows_allocated(jobs, run_result):
    if not isinstance(jobs, list) or len(jobs) > LIMIT:
        raise ValueError('Malformed bounded Windows job history')
    ids = set()
    gates = set()
    workers = []
    skipped_call = False
    for job in jobs:
        if (
            not isinstance(job, dict)
            or type(job.get('id')) is not int
            or job['id'] <= 0
            or job['id'] in ids
            or job.get('name') not in WINDOWS_JOBS
            or job.get('status') != 'completed'
            or job.get('conclusion') not in RESULTS | {'skipped'}
            or type(job.get('run_attempt')) is not int
            or job['run_attempt'] < 1
        ):
            raise ValueError('Unexpected Windows nightly job metadata')
        ids.add(job['id'])
        if job['name'] == GATE_JOB and job['conclusion'] == 'success':
            gates.add(job['run_attempt'])
        if job['name'] in WINDOWS_WORKERS:
            workers.append(job)
        elif job['name'] in {'tests', 'tests / Tests verdict'} and job['conclusion'] == 'skipped':
            skipped_call = True
    if not jobs and run_result not in {'cancelled', 'startup_failure'}:
        raise ValueError('Missing Windows nightly job history')
    if run_result == 'success' and (not gates or not (workers or skipped_call)):
        raise ValueError('Missing successful gate or Windows workload decision')
    allocated = False
    for job in workers:
        result, runner = job['conclusion'], job.get('runner_id')
        if 'runner_id' not in job or (
            runner is not None and (type(runner) is not int or runner < 0)
        ):
            raise ValueError('Unknown Windows runner allocation')
        if not runner:
            if result not in {'skipped', 'cancelled', 'startup_failure'}:
                raise ValueError('Windows outcome without allocation')
        else:
            authorized_by_gate = any(attempt <= job['run_attempt'] for attempt in gates)
            if not authorized_by_gate or result == 'skipped' or not job.get('started_at'):
                raise ValueError('Ambiguous Windows attempt')
            allocated = True
    return allocated


def changed_windows_paths(value, paginated, baseline):
    """Return unique changed paths, or None when complete ancestry/paths cannot be established."""
    if not isinstance(value, dict):
        raise ValueError('Malformed comparison')
    files = value.get('files')
    commits = value.get('commits')
    total = value.get('total_commits')
    status = value.get('status')
    base = value.get('merge_base_commit')
    if (
        not isinstance(files, list)
        or len(files) > 300
        or not isinstance(commits, list)
        or type(total) is not int
        or total < len(commits)
        or status not in {'ahead', 'behind', 'diverged', 'identical'}
        or not isinstance(base, dict)
        or not isinstance(base.get('sha'), str)
        or not SHA.fullmatch(base['sha'])
    ):
        raise ValueError('Malformed comparison metadata')
    paths = set()
    for file in files:
        if not isinstance(file, dict) or (
            file.get('status') == 'renamed' and 'previous_filename' not in file
        ):
            raise ValueError('Malformed comparison file')
        for path in [file.get('filename')] + (
            [file['previous_filename']] if 'previous_filename' in file else []
        ):
            if not isinstance(path, str) or not path or '\x00' in path:
                raise ValueError('Malformed comparison path')
            paths.add(path)
    if (
        paginated
        or total > len(commits)
        or len(files) == 300
        or status in {'behind', 'diverged'}
        or base['sha'] != baseline
    ):
        return None
    return paths


def decide_windows(runs, load_jobs, compare, sha, current_id, truncated=False):
    if (
        not isinstance(sha, str)
        or not SHA.fullmatch(sha)
        or type(current_id) is not int
        or current_id <= 0
    ):
        raise ValueError('Invalid source/run identity')
    if not isinstance(runs, list) or len(runs) > LIMIT:
        raise ValueError('Invalid bounded history')
    ids = set()
    for run in runs:
        if (
            not isinstance(run, dict)
            or type(run.get('id')) is not int
            or run['id'] <= 0
            or run['id'] in ids
        ):
            raise ValueError('Malformed/duplicate Windows run')
        ids.add(run['id'])
    for run in sorted(runs, key=lambda item: item['id'], reverse=True):
        if run['id'] >= current_id:
            continue
        if run.get('status') in {'queued', 'requested', 'waiting', 'pending', 'in_progress'}:
            continue
        previous, result = run.get('head_sha'), run.get('conclusion')
        if (
            run.get('status') != 'completed'
            or run.get('head_branch') != 'main'
            or run.get('event') not in ('schedule', 'workflow_dispatch')
            or not isinstance(previous, str)
            or not SHA.fullmatch(previous)
            or result not in RESULTS | {'skipped', 'stale'}
        ):
            raise ValueError('Malformed prior Windows run')
        if not windows_allocated(load_jobs(run['id']), result):
            continue
        prior = f'Prior allocated run {run["id"]} ({result}), source {previous}.'
        if previous == sha:
            return False, f'{prior} Same SHA: 0 unmatched changed paths.'
        value, paginated = compare(previous, sha)
        paths = changed_windows_paths(value, paginated, previous)
        if paths is None:
            return (
                True,
                f'{prior} Comparison is incomplete or baseline is not an ancestor; allocating conservatively.',
            )
        matched = sum(is_windows_path(path) for path in paths)
        return (
            matched > 0,
            f'{prior} {matched} Windows-relevant and {len(paths) - matched} unmatched changed paths.',
        )
    if runs or truncated:
        return True, 'No allocated Windows attempt found within bounded history.'
    return True, 'Initial source: no prior allocated Windows attempt.'


def request_json(path):
    repository = os.environ['GITHUB_REPOSITORY']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('Invalid repository')
    request = Request(
        f'https://api.github.com/repos/{repository}/{path}',
        headers={
            'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
        },
    )
    with urlopen(request, timeout=10) as response:
        raw = response.read(1024 * 1024 + 1)
        paginated = bool(response.headers.get('Link'))
    if len(raw) > 1024 * 1024:
        raise ValueError('Oversized metadata')
    return json.loads(raw), paginated


def api(path):
    return request_json(f'actions/{path}')[0]


def collection(value, key):
    if (
        not isinstance(value, dict)
        or not isinstance(value.get(key), list)
        or type(value.get('total_count')) is not int
    ):
        raise ValueError('Malformed Actions collection')
    rows = value[key]
    if value['total_count'] < len(rows) or len(rows) > LIMIT:
        raise ValueError('Inconsistent Actions collection')
    return rows, value['total_count'] > len(rows)


def main(profile='macos'):
    if profile == 'windows':
        workflow, platform = WINDOWS_WORKFLOW, 'Windows'
    elif profile == 'macos':
        workflow, platform = WORKFLOW, 'macOS'
    else:
        raise ValueError('Unknown nightly profile')
    started = datetime.now(timezone.utc)
    try:
        if os.environ['GITHUB_REF'] != 'refs/heads/main' or os.environ['GITHUB_EVENT_NAME'] not in (
            'schedule',
            'workflow_dispatch',
        ):
            raise ValueError('Main scheduled/manual only')
        sha = os.environ['GITHUB_SHA']
        runs, truncated = collection(
            api(f'workflows/{workflow}/runs?branch=main&per_page={LIMIT}'), 'workflow_runs'
        )

        def jobs(run_id):
            job_filter = 'all' if profile == 'windows' else 'latest'
            rows, more = collection(
                api(f'runs/{run_id}/jobs?filter={job_filter}&per_page={LIMIT}'), 'jobs'
            )
            if more:
                raise ValueError('Truncated jobs')
            return rows

        run_id = int(os.environ['GITHUB_RUN_ID'])
        if profile == 'windows':
            should_run, reason = decide_windows(
                runs,
                jobs,
                lambda base, head: request_json(f'compare/{base}...{head}'),
                sha,
                run_id,
                truncated,
            )
        else:
            should_run, reason = decide(runs, jobs, sha, run_id, truncated)
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
            output.write(f'should_run={str(should_run).lower()}\nsource_sha={sha}\n')
        summary = f'### Nightly: {"run" if should_run else f"skip {platform} allocation"}\n\nSource: `{sha}`\n\n{reason}\n'
        if profile == 'windows':
            ended = datetime.now(timezone.utc)
            summary += (
                f'\nGate (UTC): {started:%Y-%m-%d %H:%M:%SZ} to {ended:%Y-%m-%d %H:%M:%SZ}.\n'
            )
            summary += (
                '\nSee Tests verdict for the workload result and timings.\n'
                if should_run
                else '\nWindows workload: not run. A skip is not a pass.\n'
            )
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as output:
            output.write(summary)
        print(reason)
        return 0
    except (OSError, ValueError, KeyError, TypeError):
        message = f'Nightly metadata gate failed; no {platform} allocation. Inspect bounded Actions history/access. No source was certified.'
        print(message, file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as output:
                output.write(message + '\n')
        return 1


if __name__ == '__main__':
    sys.exit(main(*sys.argv[1:]))
