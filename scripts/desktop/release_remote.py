"""Finite GitHub release operations: observation, draft/upload, separate publication.

No rebuild, clobber, deletion, tag move or automatic mutation retry. Transport failures
are unknown effects, recorded before returning control for read-only reconciliation.
"""

import hashlib
import json
import subprocess
import time
from urllib.parse import quote

from release_artifact import digest, regular
from release_metadata import PRODUCT, REPOSITORY
from release_timing import stage, utc


class GitHub:
    def __init__(self, journal):
        self.journal = journal

    def note(self, value):
        self.journal.write(json.dumps({**value, 'at': utc()}, sort_keys=True) + '\n')
        self.journal.flush()
        import os

        os.fsync(self.journal.fileno())

    def api(self, endpoint, method='GET', data=None, *, asset=None):
        mutation = method != 'GET'
        if mutation:
            self.note({'effect': method + ' ' + endpoint, 'outcome': 'unknown until reconciled'})
        args = ['gh', 'api', endpoint, '--method', method]
        if data is not None:
            args += ['--input', '-']
        if asset:
            args += ['--header', 'Content-Type: application/octet-stream', '--input', str(asset)]
        started = time.monotonic()
        try:
            result = subprocess.run(
                args,
                input=json.dumps(data).encode() if data is not None else None,
                capture_output=True,
                timeout=180,
            )
            if result.returncode:
                if not mutation and b'(HTTP 404)' in result.stderr:
                    return None
                raise RuntimeError(
                    'GitHub request refused/unavailable; inspect exact read-only status, never retry blindly'
                )
            value = json.loads(result.stdout)
        except BaseException:
            self.note(
                {
                    'effect': method + ' ' + endpoint,
                    'outcome': 'failed or unknown; original request not retried',
                    'elapsedSeconds': round(time.monotonic() - started, 3),
                }
            )
            raise
        self.note(
            {
                'effect': method + ' ' + endpoint,
                'outcome': 'observed',
                'id': value.get('id') if isinstance(value, dict) else None,
                'elapsedSeconds': round(time.monotonic() - started, 3),
            }
        )
        return value

    def download_hash(self, endpoint, expected_size):
        if type(expected_size) is not int or not 0 < expected_size <= 2 * 1024 * 1024 * 1024:
            raise ValueError('Remote asset size is outside supported bounds')
        with stage('remote-asset-download-hash'):
            return self._download_hash(endpoint, expected_size)

    def _download_hash(self, endpoint, expected_size):
        import os
        import queue
        import threading

        child = subprocess.Popen(
            ['gh', 'api', endpoint, '--header', 'Accept: application/octet-stream'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        value, count = hashlib.sha256(), 0
        deadline = time.monotonic() + 180
        blocks = queue.Queue(maxsize=4)

        def pump():
            try:
                while True:
                    block = os.read(child.stdout.fileno(), 1024 * 1024)
                    blocks.put(block)
                    if not block:
                        return
            except OSError:
                blocks.put(b'')

        threading.Thread(target=pump, daemon=True).start()
        try:
            while True:
                remaining = deadline - time.monotonic()
                try:
                    if remaining <= 0:
                        raise queue.Empty
                    block = blocks.get(timeout=remaining)
                except queue.Empty:
                    raise TimeoutError('Remote digest download deadline') from None
                if not block:
                    break
                count += len(block)
                if count > expected_size:
                    raise ValueError('Remote asset exceeds selected size')
                value.update(block)
            if child.wait(timeout=max(0.01, deadline - time.monotonic())) or count != expected_size:
                raise ValueError('Remote asset download failed or size differs')
            return value.hexdigest()
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=10)
            child.stdout.close()


def release_for_tag(github, prefix, tag):
    release = github.api(prefix + '/releases/tags/' + quote(tag, safe=''))
    if release is not None:
        if not isinstance(release, dict):
            raise ValueError('Remote release observation malformed')
        return release
    listing = github.api(prefix + '/releases?per_page=100')
    if (
        not isinstance(listing, list)
        or len(listing) >= 100
        or any(not isinstance(item, dict) for item in listing)
    ):
        raise ValueError('Remote release set unavailable or unbounded')
    matches = [item for item in listing if item.get('tag_name') == tag]
    if not matches:
        return None
    if len(matches) != 1:
        raise ValueError('Ambiguous remote release tag; reconcile without creation')
    candidate = matches[0]
    identifier = candidate.get('id')
    if candidate.get('draft') is not True or type(identifier) is not int or identifier <= 0:
        raise ValueError('Remote by-tag/list conflict; reconcile without creation')
    draft = github.api(prefix + '/releases/' + str(identifier))
    if (
        not isinstance(draft, dict)
        or type(draft.get('id')) is not int
        or draft.get('id') != identifier
        or draft.get('tag_name') != tag
        or draft.get('draft') is not True
    ):
        raise ValueError('Draft observation changed/unavailable; reconcile without creation')
    return draft


def build_preflight(github, commit, version):
    prefix = 'repos/' + REPOSITORY
    tag = github.api(prefix + '/git/ref/tags/' + quote('v' + version, safe=''))
    if tag is not None and (
        tag.get('object', {}).get('type') != 'commit' or tag['object'].get('sha') != commit
    ):
        raise ValueError('Remote tag conflicts with selected build source')
    release = release_for_tag(github, prefix, 'v' + version)
    if release is not None:
        raise ValueError(
            'Existing release/draft: reconcile and reuse its selected artifact, never rebuild during release recovery'
        )


def assets_for(record_path, record):
    dmg = record_path.parent / record['artifact']['name']
    checksum = record_path.parent / (dmg.name + '.sha256')
    if (
        digest(dmg) != record['artifact']['sha256']
        or regular(dmg).st_size != record['artifact']['size']
    ):
        raise ValueError('Selected DMG changed')
    if checksum.read_text() != record['artifact']['sha256'] + '  ' + dmg.name + '\n':
        raise ValueError('Selected checksum differs')
    return {
        path.name: {'path': path, 'size': regular(path).st_size, 'sha256': digest(path)}
        for path in (dmg, checksum, record_path)
    }


def release_body(record, notes):
    """Legacy single-platform macOS body (unchanged for published 0.1.x records)."""
    return (
        notes
        + '\nSource: '
        + record['repository']
        + '@'
        + record['commit']
        + '\nDMG SHA-256: '
        + record['artifact']['sha256']
        + '\nSigning: '
        + record['signing']
        + '\n'
    )


LABEL = {'macos-arm64': ('macOS ARM64', 'DMG'), 'windows-x64': ('Windows x64', 'Installer')}


def set_body(release_set, notes):
    """Release-set body: every included platform's exact artifact and signing text."""
    lines = [
        notes,
        'Source: ' + release_set['repository'] + '@' + release_set['commit'],
        'Platforms: ' + ', '.join(LABEL[item['platform']][0] for item in release_set['entries']),
    ]
    for item in release_set['entries']:
        label, kind = LABEL[item['platform']]
        artifact = item['assets'][0]
        lines.append(label + ' ' + kind + ' SHA-256: ' + artifact['sha256'])
        lines.append(label + ' signing: ' + item['signing'])
    return '\n'.join(lines) + '\n'


def set_record(release_set):
    """The publisher's view of a set: shared identity plus an explicit platform list."""
    return {
        'repository': release_set['repository'],
        'commit': release_set['commit'],
        'version': release_set['version'],
        'tag': release_set['tag'],
        'notesSha256': release_set['notesSha256'],
        'sourceDirty': False,
        'platforms': list(release_set['platforms']),
        'entries': release_set['entries'],
    }


class Release:
    def __init__(
        self,
        github,
        record,
        notes,
        assets,
        prerelease,
        latest,
        *,
        before_effect=None,
        release_set=None,
    ):
        if release_set is not None:
            record = set_record(release_set)
        if record['repository'] != REPOSITORY or record['sourceDirty']:
            raise ValueError('Remote release requires canonical clean exact-source artifact')
        if type(prerelease) is not bool or type(latest) is not bool or (prerelease and latest):
            raise ValueError('Explicit noncontradictory prerelease/latest intent required')
        if ('-' in record['version']) != prerelease:
            raise ValueError('Prerelease version/channel intent disagrees')
        self.gh, self.record, self.assets = github, record, assets
        self.before_effect = before_effect
        self.prerelease, self.latest = prerelease, latest
        if release_set is not None:
            import hashlib as _hashlib

            if _hashlib.sha256(notes.encode()).hexdigest() != record['notesSha256']:
                raise ValueError('Reviewed notes differ from release set')
            expected = {asset['name'] for item in record['entries'] for asset in item['assets']} | {
                'release-set.json'
            }
            if set(assets) != expected:
                raise ValueError('Selected assets differ from the release set')
            self.body = set_body(release_set, notes)
        else:
            self.body = release_body(record, notes)
        self.prefix = 'repos/' + REPOSITORY
        self.tag = record['tag']

    def selected_tuple(self):
        """The exact inputs this invocation requalified, restated for human review.

        Derived in memory on every call; never stored, imported, or treated as
        approval, currency or a cached eligibility by any consumer.
        """
        record = self.record
        if 'entries' in record:
            identity = {
                'platforms': [
                    {
                        key: item[key]
                        for key in (
                            'platform',
                            'originalSource',
                            'buildSource',
                            'buildContext',
                            'inventory',
                            'payloadIdentity',
                            'signing',
                        )
                    }
                    for item in record['entries']
                ]
            }
        else:
            identity = {
                'originalSource': record['originalSource'],
                'buildSource': record['buildSource'],
                'buildContext': record['buildContext'],
                'inventory': record['inventory'],
                'payloadIdentity': record['payloadIdentity'],
            }
        return {
            'repository': record['repository'],
            'version': record['version'],
            'tag': self.tag,
            'commit': record['commit'],
            'notesSha256': record['notesSha256'],
            'bodySha256': hashlib.sha256(self.body.encode()).hexdigest(),
            'prerelease': self.prerelease,
            'latest': self.latest,
            **identity,
            'assets': [
                {'name': name, 'size': asset['size'], 'sha256': asset['sha256']}
                for name, asset in sorted(self.assets.items())
            ],
            'approval': 'none recorded here; requires genuine release-specific operator consent',
        }

    def mutate(self, endpoint, method, data=None, *, asset=None):
        if self.before_effect:
            self.before_effect()
        for selected in self.assets.values():
            if digest(selected['path']) != selected['sha256']:
                raise ValueError('Selected local asset changed before remote effect')
        return self.gh.api(endpoint, method, data, asset=asset)

    def observe(self):
        tag = self.gh.api(self.prefix + '/git/ref/tags/' + quote(self.tag, safe=''))
        if tag is not None and (
            tag.get('object', {}).get('type') != 'commit'
            or tag['object'].get('sha') != self.record['commit']
        ):
            raise ValueError('Remote tag conflicts; never move/delete it')
        release = release_for_tag(self.gh, self.prefix, self.tag)
        if release is not None:
            if (
                tag is None
                or release.get('tag_name') != self.tag
                or release.get('name') != PRODUCT + ' ' + self.record['version']
                or release.get('body') != self.body
                or release.get('prerelease') != self.prerelease
            ):
                raise ValueError('Remote release identity/body/channel conflict')
            listing = self.gh.api(
                self.prefix + '/releases/' + str(release['id']) + '/assets?per_page=100'
            )
            if not isinstance(listing, list) or len(listing) >= 100:
                raise ValueError('Remote asset set unavailable or unbounded')
            names = [asset['name'] for asset in listing]
            if len(set(names)) != len(names) or set(names) - self.assets.keys():
                raise ValueError('Unexpected/duplicate remote assets; never clobber/delete')
            for asset in listing:
                expected = self.assets[asset['name']]
                if asset.get('size') != expected['size'] or asset.get('state') != 'uploaded':
                    raise ValueError(
                        'Remote asset incomplete/conflicting; reconcile without replacement'
                    )
                observed = asset.get('digest')
                if observed is None:
                    observed = 'sha256:' + self.gh.download_hash(
                        self.prefix + '/releases/assets/' + str(asset['id']), expected['size']
                    )
                if observed != 'sha256:' + expected['sha256']:
                    raise ValueError('Remote asset digest differs')
            release = {**release, 'assets': listing}
        return tag, release

    def act(self, action, *, execute=False):
        if action not in ('status', 'draft', 'publish'):
            raise ValueError('Unknown remote operation')
        tag, release = self.observe()
        if action == 'status' or not execute:
            return {
                'executed': False,
                'tagPresent': tag is not None,
                'release': release,
                'next': 'Explicit separately authorized '
                + action
                + ' --execute only; observation grants no consent',
            }
        if release and not release['draft']:
            if set(asset['name'] for asset in release['assets']) != set(self.assets):
                raise ValueError('Published release asset set incomplete')
            return {'executed': False, 'alreadyPublished': True, 'releaseId': release['id']}
        if action == 'draft':
            if tag is None:
                self.mutate(
                    self.prefix + '/git/refs',
                    'POST',
                    {'ref': 'refs/tags/' + self.tag, 'sha': self.record['commit']},
                )
                tag, release = self.observe()
                if tag is None:
                    raise ValueError('Tag creation not observed; reconcile before another action')
            if release is None:
                self.mutate(
                    self.prefix + '/releases',
                    'POST',
                    {
                        'tag_name': self.tag,
                        'target_commitish': self.record['commit'],
                        'name': PRODUCT + ' ' + self.record['version'],
                        'body': self.body,
                        'draft': True,
                        'prerelease': self.prerelease,
                        'make_latest': 'false',
                    },
                )
                _, release = self.observe()
                if release is None or not release['draft']:
                    raise ValueError('Draft creation not observed; no retry')
            present = {asset['name'] for asset in release['assets']}
            for name, asset in self.assets.items():
                if name in present:
                    continue
                if digest(asset['path']) != asset['sha256']:
                    raise ValueError('Local upload asset changed')
                self.mutate(
                    'https://uploads.github.com/'
                    + self.prefix
                    + '/releases/'
                    + str(release['id'])
                    + '/assets?name='
                    + quote(name, safe=''),
                    'POST',
                    asset=asset['path'],
                )
                self.observe()
            _, release = self.observe()
            if len(release['assets']) != len(self.assets):
                raise ValueError('Draft upload incomplete')
            return {'executed': True, 'draft': True, 'releaseId': release['id']}
        if (
            tag is None
            or release is None
            or set(asset['name'] for asset in release['assets']) != set(self.assets)
        ):
            raise ValueError('Separate publication requires a complete verified existing draft')
        for asset in self.assets.values():
            if digest(asset['path']) != asset['sha256']:
                raise ValueError('Local artifact changed before publication')
        self.mutate(
            self.prefix + '/releases/' + str(release['id']),
            'PATCH',
            {
                'draft': False,
                'prerelease': self.prerelease,
                'make_latest': 'true' if self.latest else 'false',
            },
        )
        _, observed = self.observe()
        if observed is None or observed['draft']:
            raise ValueError('Publication outcome not observed; reconcile only, no retry')
        if self.latest:
            latest = self.gh.api(self.prefix + '/releases/latest')
            if latest is None or latest['id'] != observed['id']:
                raise ValueError('Publication/latest observation disagrees; do not republish')
        return {'executed': True, 'published': True, 'releaseId': observed['id']}
