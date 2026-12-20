import copy
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import chdir, redirect_stdout
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import patch

import main_reuse

REPO = {'id': 42, 'full_name': 'eye1/ai-garmin-trainer'}
BEFORE_MERGE = '2026-12-20T00:06:28Z'
MERGED = '2026-12-20T00:28:33Z'
WORKFLOW_PATH = Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml'


class PublicEvidenceTransportTest(unittest.TestCase):
    def test_reads_only_bounded_complete_responses_without_credentials_or_redirects(self):
        for status, headers, body, refusal in (
            (200, {'Content-Length': '2'}, b'{}', None),
            (302, {'Location': 'https://other.invalid/'}, b'{}', 'provider did not return success'),
            (403, {}, b'{}', 'provider did not return success'),
            (200, {'Link': '<next>; rel="next"'}, b'{}', 'provider listing continues'),
            (200, {'Content-Length': '10'}, b'{}', 'incomplete provider body'),
            (200, {}, b' ' * (main_reuse.LIMIT + 1), 'evidence exceeds size bound'),
        ):
            with (
                self.subTest(status=status, headers=headers),
                patch('main_reuse.HTTPSConnection') as connect,
            ):
                connection = connect.return_value
                response = connection.getresponse.return_value.__enter__.return_value
                response.status = status
                response.getheader.side_effect = headers.get
                response.read.return_value = body
                if refusal:
                    with self.assertRaisesRegex(main_reuse.NoReuse, refusal):
                        main_reuse.github_get('pulls/7')
                else:
                    self.assertEqual(main_reuse.github_get('pulls/7'), {})
                    response.read.assert_called_once_with(main_reuse.LIMIT + 1)
                connect.assert_called_once_with('api.github.com', timeout=4)
                connection.request.assert_called_once()
                self.assertEqual(
                    connection.request.call_args.args,
                    ('GET', '/repos/eye1/ai-garmin-trainer/pulls/7'),
                )
                sent_headers = connection.request.call_args.kwargs['headers']
                self.assertEqual(sent_headers['User-Agent'], 'outbeat-ci-reuse')
                self.assertNotIn('Authorization', sent_headers)
                connection.close.assert_called_once()


class MainReuseTest(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.repo = tmp / 'source'
        self.repo.mkdir()
        self.enterContext(chdir(self.repo))
        self.git('init', '-q', '-b', 'main')
        Path('README.md').write_text('base\n')
        self.base = self.commit('base')
        self.git('switch', '-qc', 'feature')
        Path('app.txt').write_text('change\n')
        self.head = self.commit('feature')
        self.git('switch', '-q', 'main')
        self.git('merge', '--no-ff', '--no-edit', 'feature')
        self.tested = self.git('rev-parse', 'HEAD')
        self.tree = self.git('rev-parse', 'HEAD^{tree}')
        self.git('reset', '--hard', self.base)
        self.git('merge', '--squash', 'feature')
        self.squash = self.commit('squash')
        self.assertNotEqual(self.tested, self.squash)
        self.assertEqual(self.git('rev-parse', 'HEAD^{tree}'), self.tree)
        self.event = {
            'before': self.base,
            'after': self.squash,
            'ref': 'refs/heads/main',
            'forced': False,
            'created': False,
            'deleted': False,
            'repository': REPO,
        }
        self.event_path, self.output, self.summary = (
            tmp / name for name in ('event', 'out', 'summary')
        )
        self.env = {
            'GITHUB_EVENT_NAME': 'push',
            'GITHUB_REF': 'refs/heads/main',
            'GITHUB_REF_PROTECTED': 'true',
            'GITHUB_RUN_ATTEMPT': '1',
            'GITHUB_SHA': self.squash,
            'GITHUB_REPOSITORY': REPO['full_name'],
            'GITHUB_REPOSITORY_ID': str(REPO['id']),
            'GITHUB_WORKFLOW_REF': f'{REPO["full_name"]}/.github/workflows/ci.yml@refs/heads/main',
            'GITHUB_EVENT_PATH': str(self.event_path),
            'GITHUB_OUTPUT': str(self.output),
            'GITHUB_STEP_SUMMARY': str(self.summary),
        }
        self.fixture = self.provider_fixture()

    def git(self, *args):
        return (
            subprocess.check_output(
                [
                    'git',
                    '-c',
                    'user.name=CI Test',
                    '-c',
                    'user.email=ci@example.com',
                    '-c',
                    'commit.gpgsign=false',
                    *args,
                ],
                cwd=self.repo,
                stderr=subprocess.PIPE,
                timeout=5,
            )
            .decode()
            .strip()
        )

    def commit(self, message):
        self.git('add', '-A')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def provider_fixture(self):
        self.check_path = (
            f'commits/{self.head}/check-runs?check_name=Validate&filter=latest&per_page=20'
        )
        self.run_path = 'actions/runs/50'
        self.jobs_path = f'{self.run_path}/attempts/2/jobs?per_page=20'
        self.tested_path = f'git/commits/{self.tested}'
        self.pulls_path = f'commits/{self.squash}/pulls?per_page=2'
        self.squash_path = f'git/commits/{self.squash}'
        success = {'status': 'completed', 'conclusion': 'success'}
        return copy.deepcopy(
            {
                self.pulls_path: [{'number': 7}],
                self.squash_path: {
                    'sha': self.squash,
                    'parents': [{'sha': self.base}],
                    'tree': {'sha': self.tree},
                    'committer': {'name': 'GitHub', 'email': 'noreply@github.com'},
                    'verification': {'verified': True, 'reason': 'valid'},
                },
                'pulls/7': {
                    'number': 7,
                    'merged': True,
                    'merged_at': MERGED,
                    'merge_commit_sha': self.squash,
                    'base': {'sha': self.base, 'ref': 'main', 'repo': REPO},
                    'head': {'sha': self.head, 'ref': 'feature', 'repo': dict(REPO)},
                },
                self.check_path: {
                    'total_count': 1,
                    'check_runs': [
                        {
                            **success,
                            'name': 'Validate',
                            'head_sha': self.head,
                            'id': 60,
                            'app': {'id': 15368},
                            'check_suite': {'id': 70},
                            'details_url': 'https://github.com/eye1/ai-garmin-trainer/actions/runs/50/job/60',
                            'completed_at': BEFORE_MERGE,
                        }
                    ],
                },
                self.run_path: {
                    **success,
                    'id': 50,
                    'run_attempt': 2,
                    'check_suite_id': 70,
                    'head_sha': self.head,
                    'head_branch': 'feature',
                    'head_repository': REPO,
                    'repository': REPO,
                    'event': 'pull_request',
                    'path': '.github/workflows/ci.yml',
                    'pull_requests': [],
                },
                self.jobs_path: {
                    'total_count': 1,
                    'jobs': [
                        {
                            **success,
                            'id': 60,
                            'name': 'Validate',
                            'run_id': 50,
                            'run_attempt': 2,
                            'head_sha': self.head,
                            'completed_at': BEFORE_MERGE,
                            'steps': [
                                {**success, 'number': 2, 'name': 'Checkout'},
                                {
                                    **success,
                                    'number': 10,
                                    'name': f'Validate PR merge v1 7 {self.tested}',
                                },
                            ],
                        }
                    ],
                },
                self.tested_path: {
                    'sha': self.tested,
                    'parents': [{'sha': self.base}, {'sha': self.head}],
                    'tree': {'sha': self.tree},
                },
            }
        )

    def route(self, get, route, reason, **env):
        self.event_path.write_text(json.dumps(self.event))
        self.summary.write_text('')
        self.output.write_text('')
        with redirect_stdout(io.StringIO()) as log:
            main_reuse.main({**self.env, **env}, get)
        self.assertEqual(self.output.read_text(), f'route={route}\n')
        self.assertEqual(log.getvalue(), self.summary.read_text())
        self.assertIn(reason, log.getvalue())
        return log.getvalue()

    def deny(self, path):
        self.fail(f'ineligible push contacted provider: {path}')

    def test_exact_merge_tree_reuses_full_validate_from_current_attempt(self):
        shallow = self.repo.with_name('shallow')
        self.git('clone', '--depth=2', '--branch=main', self.repo.as_uri(), str(shallow))
        with chdir(shallow):
            self.route(
                self.fixture.__getitem__,
                'reuse',
                f'PR #7, Actions run 50 attempt 2, tested tree `{self.tree}`',
            )

    def test_event_and_checkout_mismatches_do_not_contact_provider(self):
        for key, value in (
            ('GITHUB_EVENT_NAME', 'pull_request'),
            ('GITHUB_EVENT_NAME', 'workflow_dispatch'),
            ('GITHUB_RUN_ATTEMPT', '2'),
            ('GITHUB_REF_PROTECTED', 'false'),
            ('GITHUB_REPOSITORY', 'other/repo'),
        ):
            with self.subTest(key=key, value=value):
                self.route(
                    self.deny, 'full', 'not a first-attempt protected main push', **{key: value}
                )
        self.route(self.deny, 'full', 'not a single checked-out commit', GITHUB_SHA=self.head)
        self.event['forced'] = True
        self.route(self.deny, 'full', 'not a single checked-out commit')

    def test_multi_commit_push_does_not_contact_provider(self):
        Path('later.txt').write_text('another change')
        after = self.commit('second commit')
        self.event['after'] = after
        self.route(self.deny, 'full', 'not a single checked-out commit', GITHUB_SHA=after)

    def test_contract_change_does_not_contact_provider(self):
        self.git('reset', '--hard', self.base)
        workflow = Path('.github/workflows/ci.yml')
        workflow.parent.mkdir(parents=True)
        workflow.write_text('still CI\n')
        after = self.commit('change validation contract')
        self.event['after'] = after
        self.route(self.deny, 'full', 'validation contract changed', GITHUB_SHA=after)

    def test_direct_or_ambiguous_push_and_fork_fall_back(self):
        mutations = [
            (self.pulls_path, [], 'no unique associated pull request'),
            (self.pulls_path, [{'number': 7}, {'number': 8}], 'no unique associated pull request'),
        ]
        for path, value, reason in mutations:
            self.route({**self.fixture, path: value}.__getitem__, 'full', reason)
        self.fixture['pulls/7']['head']['repo']['id'] = 999
        self.route(self.fixture.__getitem__, 'full', 'no exact same-repository merged pull request')

    def test_moved_base_changed_bytes_or_mode_do_not_reuse(self):
        original = self.fixture[self.tested_path]
        Path('app.txt').write_text('different bytes\n')
        self.git('add', 'app.txt')
        bytes_tree = self.git('write-tree')
        self.git('reset', '--hard', self.squash)
        self.git('update-index', '--chmod=+x', 'app.txt')
        mode_tree = self.git('write-tree')
        for change in (
            {'parents': [{'sha': self.head}, {'sha': self.base}]},
            {'parents': [{'sha': self.git('rev-parse', 'HEAD')}, {'sha': self.head}]},
            {'tree': {'sha': bytes_tree}},
            {'tree': {'sha': mode_tree}},
        ):
            with self.subTest(change=change):
                self.route(
                    {**self.fixture, self.tested_path: {**original, **change}}.__getitem__,
                    'full',
                    'tested merge parents or tree differ',
                )

    def test_stale_wrong_failed_and_incomplete_provider_records_fall_back(self):
        mutations = (
            ((self.squash_path, 'verification', 'verified'), False),
            ((self.check_path, 'total_count'), 2),
            ((self.check_path, 'check_runs', 0, 'head_sha'), self.base),
            ((self.check_path, 'check_runs', 0, 'app', 'id'), 1),
            ((self.check_path, 'check_runs', 0, 'completed_at'), MERGED),
            ((self.check_path, 'check_runs', 0, 'conclusion'), 'failure'),
            ((self.run_path, 'event'), 'push'),
            ((self.run_path, 'path'), '.github/workflows/nightly.yml'),
            ((self.run_path, 'repository'), {'id': 99, 'full_name': REPO['full_name']}),
            ((self.jobs_path, 'jobs', 0, 'id'), 999),
            ((self.jobs_path, 'jobs', 0, 'run_attempt'), 1),
            ((self.jobs_path, 'jobs', 0, 'steps', 0, 'conclusion'), 'failure'),
            ((self.jobs_path, 'jobs', 0, 'steps', 1, 'conclusion'), 'skipped'),
            ((self.jobs_path, 'jobs', 0, 'steps', 1, 'name'), 'Validate'),
            (
                (self.jobs_path, 'jobs', 0, 'steps', 1, 'name'),
                f'Validate PR merge v1 8 {self.tested}',
            ),
        )
        for keys, value in mutations:
            with self.subTest(keys=keys, value=value):
                fixture = copy.deepcopy(self.fixture)
                node = fixture
                for key in keys[:-1]:
                    node = node[key]
                node[keys[-1]] = value
                self.route(fixture.__getitem__, 'full', 'Running full validation')
        job = self.fixture[self.jobs_path]['jobs'][0]
        job['steps'].append(dict(job['steps'][-1]))
        self.route(self.fixture.__getitem__, 'full', 'no unique PR validation receipt')

    def test_attempt_change_during_proof_falls_back(self):
        run_lookups = 0

        def get(path):
            nonlocal run_lookups
            if path == self.run_path:
                run_lookups += 1
                if run_lookups == 2:
                    return {**self.fixture[path], 'run_attempt': 3}
            return self.fixture[path]

        self.route(get, 'full', 'current check or attempt changed')

    def test_provider_errors_fall_back_without_printing_payload(self):
        for error in (
            TimeoutError('untrusted text'),
            OSError('untrusted text'),
            ValueError('untrusted text'),
            IncompleteRead(b'untrusted text'),
        ):
            with self.subTest(error=type(error).__name__):

                def get(_path):
                    raise error

                self.assertNotIn('untrusted text', self.route(get, 'full', 'evidence unavailable'))

    def test_selected_workflow_shell_propagates_npm_failure_and_refuses_wrong_checkout(self):
        workflow = WORKFLOW_PATH.read_text()
        selected = workflow.split('        id: full\n', 1)[1].split('\n      - name: ', 1)[0]
        shell = selected.split('        run: |\n', 1)[1]
        shell = '\n'.join(line.removeprefix('          ') for line in shell.splitlines())
        Path('package.json').write_text(
            json.dumps({'scripts': {'validate:ci': 'node -e "process.exit(17)"'}})
        )
        for expected, code in ((self.squash, 17), (self.head, 1)):
            with self.subTest(code=code):
                completed = subprocess.run(
                    ['bash', '-e', '-o', 'pipefail', '-c', shell],
                    cwd=self.repo,
                    env={**os.environ, 'GITHUB_SHA': expected},
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                self.assertEqual(completed.returncode, code, completed.stdout + completed.stderr)
                self.assertEqual('validate:ci' in completed.stdout, code == 17)


if __name__ == '__main__':
    unittest.main()
