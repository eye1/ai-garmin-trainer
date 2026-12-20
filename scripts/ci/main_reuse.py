"""Prove that the required PR job validated this exact main integration tree."""

import json
import os
import re
import subprocess
from contextlib import closing
from datetime import datetime
from http.client import HTTPException, HTTPSConnection
from pathlib import Path

REPO = 'eye1/ai-garmin-trainer'
MAIN = 'refs/heads/main'
WORKFLOW = '.github/workflows/ci.yml'
RECEIPT = 'Validate PR merge v1 '
LIMIT = 1024 * 1024
PAGE = 20
CONTRACT = (
    '.github',
    'scripts',
    '.gitattributes',
    '.gitmodules',
    '.npmrc',
    'package.json',
    'package-lock.json',
    'ruff.toml',
    'eslint.config.*',
    'knip.*',
    '.prettier*',
    'prettier.config.*',
    'tsconfig*.json',
    'next.config.*',
    'vitest.config.*',
    'src-tauri/Cargo.toml',
    'src-tauri/rustfmt.toml',
    'rust-toolchain*',
    'rustfmt.toml',
)


class NoReuse(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise NoReuse(reason)


def sha(value):
    return isinstance(value, str) and value != '0' * 40 and re.fullmatch(r'[0-9a-f]{40}', value)


def positive_id(value):
    return type(value) is int and value > 0


def timestamp(value):
    require(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', value), 'invalid provider time')
    return datetime.fromisoformat(value)


def succeeded(row):
    return row['status'] == 'completed' and row['conclusion'] == 'success'


def one(rows, reason):
    require(isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], dict), reason)
    return rows[0]


def complete_page(response, key):
    rows = response[key]
    require(
        isinstance(rows, list)
        and type(response['total_count']) is int
        and response['total_count'] == len(rows) <= PAGE
        and all(isinstance(row, dict) for row in rows),
        'incomplete provider listing',
    )
    return rows


def github_get(path):
    headers = {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'outbeat-ci-reuse',
        'X-GitHub-Api-Version': '2022-11-28',
    }
    with closing(HTTPSConnection('api.github.com', timeout=4)) as connection:
        connection.request('GET', f'/repos/{REPO}/{path}', headers=headers)
        with connection.getresponse() as response:
            require(response.status == 200, 'provider did not return success')
            require(
                'rel="next"' not in response.getheader('Link', ''), 'provider listing continues'
            )
            return bounded_json(response, response.getheader('Content-Length'))


def bounded_json(stream, content_length=None):
    raw = stream.read(LIMIT + 1)
    require(len(raw) <= LIMIT, 'evidence exceeds size bound')
    require(content_length is None or content_length == str(len(raw)), 'incomplete provider body')
    return json.loads(raw)


def git(*args):
    return (
        subprocess.check_output(['git', *args], stderr=subprocess.DEVNULL, timeout=4)
        .decode()
        .strip()
    )


def repository_matches(info, repo_id):
    return type(info['id']) is int and info['id'] == repo_id and info['full_name'] == REPO


def main_checkout(env):
    require(
        env.get('GITHUB_EVENT_NAME') == 'push'
        and env.get('GITHUB_REF') == MAIN
        and env.get('GITHUB_REF_PROTECTED') == 'true'
        and env.get('GITHUB_RUN_ATTEMPT') == '1'
        and env.get('GITHUB_REPOSITORY') == REPO
        and env.get('GITHUB_WORKFLOW_REF') == f'{REPO}/{WORKFLOW}@{MAIN}',
        'not a first-attempt protected main push',
    )
    with Path(env['GITHUB_EVENT_PATH']).open('rb') as stream:
        event = bounded_json(stream)
    base, after = event['before'], event['after']
    repo_id = event['repository']['id']
    require(
        positive_id(repo_id)
        and str(repo_id) == env.get('GITHUB_REPOSITORY_ID')
        and repository_matches(event['repository'], repo_id)
        and event['ref'] == MAIN
        and all(event[key] is False for key in ('created', 'deleted', 'forced'))
        and sha(base)
        and sha(after)
        and base != after
        and after == env.get('GITHUB_SHA') == git('rev-parse', 'HEAD')
        and git('show', '-s', '--format=%P', after).split() == [base],
        'not a single checked-out commit on the event parent',
    )
    require(
        not git('diff', '--name-only', '--no-renames', base, after, '--', *CONTRACT),
        'validation contract changed',
    )
    tree = git('rev-parse', 'HEAD^{tree}')
    require(sha(tree), 'checkout tree unavailable')
    return base, after, tree, repo_id


def merged_pr(get, base, after, tree, repo_id):
    commit = get(f'git/commits/{after}')
    require(
        commit['sha'] == after
        and commit['tree']['sha'] == tree
        and [row['sha'] for row in commit['parents']] == [base]
        and commit['committer']['name'] == 'GitHub'
        and commit['committer']['email'] == 'noreply@github.com'
        and commit['verification']['verified'] is True
        and commit['verification']['reason'] == 'valid',
        'not a verified GitHub squash candidate',
    )
    assoc = one(get(f'commits/{after}/pulls?per_page=2'), 'no unique associated pull request')
    number = assoc['number']
    require(positive_id(number), 'invalid pull request number')
    pr = get(f'pulls/{number}')
    head = pr['head']['sha']
    require(
        pr['number'] == number
        and pr['merged'] is True
        and pr['merge_commit_sha'] == after
        and pr['base']['sha'] == base
        and pr['base']['ref'] == 'main'
        and repository_matches(pr['base']['repo'], repo_id)
        and repository_matches(pr['head']['repo'], repo_id)
        and isinstance(pr['head']['ref'], str)
        and pr['head']['ref'] not in ('', 'main')
        and sha(head)
        and head not in (base, after),
        'no exact same-repository merged pull request',
    )
    return number, head, pr['head']['ref'], timestamp(pr['merged_at'])


def check_for_head(get, head, merged_at):
    checks = complete_page(
        get(f'commits/{head}/check-runs?check_name=Validate&filter=latest&per_page={PAGE}'),
        'check_runs',
    )
    check = one(checks, 'no unique current Validate check')
    job_id = check['id']
    require(
        positive_id(job_id)
        and positive_id(check['check_suite']['id'])
        and check['name'] == 'Validate'
        and check['app']['id'] == 15368
        and check['head_sha'] == head
        and succeeded(check)
        and timestamp(check['completed_at']) < merged_at,
        'current exact-head Validate did not succeed before merge',
    )
    link = re.fullmatch(
        rf'https://github\.com/{REPO}/actions/runs/([1-9][0-9]*)/job/{job_id}',
        check['details_url'],
    )
    require(link, 'Validate is not linked to its Actions job')
    return check, int(link[1])


def tested_merge(get, number, head, branch, merged_at, repo_id):
    check, run_id = check_for_head(get, head, merged_at)
    run_path = f'actions/runs/{run_id}'
    run = get(run_path)
    attempt = run['run_attempt']
    require(
        run['id'] == run_id
        and positive_id(attempt)
        and run['check_suite_id'] == check['check_suite']['id']
        and run['path'] == WORKFLOW
        and run['event'] == 'pull_request'
        and run['head_sha'] == head
        and run['head_branch'] == branch
        and repository_matches(run['repository'], repo_id)
        and repository_matches(run['head_repository'], repo_id)
        and succeeded(run),
        'not the expected successful PR workflow run',
    )
    jobs = complete_page(get(f'{run_path}/attempts/{attempt}/jobs?per_page={PAGE}'), 'jobs')
    job = one(jobs, 'no unique Validate job in this attempt')
    require(
        job['id'] == check['id']
        and job['name'] == 'Validate'
        and job['run_id'] == run_id
        and job['run_attempt'] == attempt
        and job['head_sha'] == head
        and succeeded(job)
        and timestamp(job['completed_at']) < merged_at,
        'attempt job does not match the successful check',
    )
    steps = job['steps']
    checkout = one([row for row in steps if row['name'] == 'Checkout'], 'no unique checkout step')
    receipt = one(
        [row for row in steps if row['name'].startswith(RECEIPT)], 'no unique PR validation receipt'
    )
    match = re.fullmatch(rf'{RECEIPT}{number} ([0-9a-f]{{40}})', receipt['name'])
    require(
        succeeded(checkout)
        and succeeded(receipt)
        and checkout['number'] < receipt['number']
        and match,
        'full PR validation did not attest its checkout',
    )
    tested = match[1]
    require(sha(tested), 'invalid tested checkout')
    current_check, current_run = check_for_head(get, head, merged_at)
    require(
        current_check == check and current_run == run_id and get(run_path) == run,
        'current check or attempt changed during proof',
    )
    return tested, run_id, attempt


def prove(get, env):
    base, after, tree, repo_id = main_checkout(env)
    number, head, branch, merged_at = merged_pr(get, base, after, tree, repo_id)
    tested, run_id, attempt = tested_merge(get, number, head, branch, merged_at, repo_id)
    commit = get(f'git/commits/{tested}')
    require(
        commit['sha'] == tested
        and [row['sha'] for row in commit['parents']] == [base, head]
        and commit['tree']['sha'] == tree,
        'tested merge parents or tree differ from the main push',
    )
    return f'PR #{number}, Actions run {run_id} attempt {attempt}, tested tree `{tree}`.'


def main(env=os.environ, get=github_get):
    try:
        receipt = prove(get, env)
        route, summary = 'reuse', f'Reused full PR validation: {receipt}'
    except NoReuse as error:
        route, summary = 'full', f'Running full validation: {error}.'
    except (
        OSError,
        HTTPException,
        EOFError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        subprocess.SubprocessError,
    ) as error:
        route, summary = (
            'full',
            f'Running full validation: evidence unavailable ({type(error).__name__}).',
        )
    print(summary)
    with Path(env['GITHUB_STEP_SUMMARY']).open('a', encoding='utf-8') as stream:
        print(summary, file=stream)
    with Path(env['GITHUB_OUTPUT']).open('a', encoding='utf-8') as stream:
        print(f'route={route}', file=stream)


if __name__ == '__main__':
    main()
