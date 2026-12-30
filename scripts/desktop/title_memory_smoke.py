"""Finite authored title retry, automatic memory recovery and failure-record proof.

An owned loopback Ollama-compatible provider answers ordinary chat, fails title and
summary requests with HTTP 503 a fixed number of times, then succeeds. No private
input, real provider or primary app is involved.
"""

import argparse
import contextlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import sqlite3
import stat
import threading
import time
import uuid
import smoke_resources as resources
import http.client
from chat_smoke import MEMORY_MODEL, MODEL, memory_settings
from native_smoke import REPO, Observer, canonical, private_json, readonly, source_identity
from ordinary_identity import ordinary_preparation
from ordinary_smoke import OrdinaryRun, private_directory
from release_smoke import audit
from smoke_input import prepare

PROMPT = 'T0435 authored recovery week question'
ANSWER = 'Authored recovery-week answer; not live-provider validation.'
TITLE = 'Authored generated title'
SUMMARY = 'Authored preference: short weekday sessions during recovery weeks.'
TITLE_FAILURES = 2
SUMMARY_FAILURES = 5
BACKOFF_MS = [60_000, 300_000, 1_800_000]
JITTER_MS = 15_000
PARKED = 9007199254740991
RECORD_FIELDS = {
    'at',
    'purpose',
    'stage',
    'category',
    'status',
    'requestId',
    'responseId',
    'elapsedMs',
    'provider',
    'modelId',
    'attempt',
    'outcome',
}


def provider_reply(kind, failures_seen):
    """Closed authored response for one classified request."""
    if kind == 'chat':
        return 200, {'role': 'assistant', 'content': ANSWER}
    limit = TITLE_FAILURES if kind == 'title' else SUMMARY_FAILURES
    if failures_seen < limit:
        return 503, None
    content = {'title': TITLE} if kind == 'title' else {'summary': SUMMARY, 'exclude': []}
    return 200, {'role': 'assistant', 'content': json.dumps(content)}


def classify(body):
    if body.get('stream') is True or not isinstance(body.get('messages'), list):
        raise ValueError('Non-streaming authored protocol required')
    if body.get('model') == MODEL:
        return 'chat'
    if body.get('model') != MEMORY_MODEL or body.get('tools'):
        raise ValueError('Fixed authored model required')
    payload = json.loads(body['messages'][-1]['content'])
    if set(payload) == {'firstPrompt'}:
        if payload['firstPrompt'] != PROMPT:
            raise ValueError('Unexpected title source')
        return 'title'
    if payload.get('newSources'):
        return 'summary'
    raise ValueError('Unknown memory request')


class FailingProvider:
    def __init__(self):
        self.calls = {'chat': [], 'title': [], 'summary': []}
        self.refusals = []
        self.lock = threading.Lock()
        self.startup_attempt = threading.Event()
        self.release_startup_attempt = threading.Event()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                self.connection.settimeout(5)
                length = self.headers.get('Content-Length', '')
                if (
                    self.path != '/v1/chat/completions'
                    or not length.isdigit()
                    or not 0 < int(length) <= 256 * 1024
                ):
                    self.send_error(400)
                    return
                try:
                    body = json.loads(self.rfile.read(int(length)))
                    kind = classify(body)
                except (ValueError, TypeError, KeyError, IndexError) as error:
                    with owner.lock:
                        owner.refusals.append(type(error).__name__ + ': ' + str(error)[:80])
                    self.send_error(400)
                    return
                with owner.lock:
                    seen = sum(1 for call in owner.calls[kind] if call['status'] != 200)
                    status, message = provider_reply(kind, seen)
                    owner.calls[kind].append({'status': status, 'at': time.time()})
                    hold_for_readiness = kind == 'summary' and len(owner.calls[kind]) == 3
                if hold_for_readiness:
                    owner.startup_attempt.set()
                    if not owner.release_startup_attempt.wait(120):
                        return
                if status != 200:
                    raw = b'{"error":{"message":"authored unavailable","type":"server_error"}}'
                else:
                    raw = json.dumps(
                        {
                            'id': 'authored-response',
                            'object': 'chat.completion',
                            'created': 1,
                            'model': body['model'],
                            'choices': [{'index': 0, 'finish_reason': 'stop', 'message': message}],
                            'usage': {
                                'prompt_tokens': 1,
                                'completion_tokens': 1,
                                'total_tokens': 2,
                            },
                        }
                    ).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def count(self, kind):
        with self.lock:
            return len(self.calls[kind])

    def stop(self):
        self.release_startup_attempt.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)
        if self.thread.is_alive():
            raise RuntimeError('Owned authored provider did not settle')


def configure(run, provider):
    """Keyless run-copy settings: legacy chat entry plus the authored memory entry."""
    if run.child is not None:
        raise ValueError('Stopped exclusive run copy required')
    base = json.loads((run.root / 'config/settings-v2.json').read_text())
    base['fields']['OLLAMA_BASE_URL'] = 'http://127.0.0.1:%d/v1' % provider.server.server_address[1]
    private_json(run.root / 'config/settings-v3.json', memory_settings(base))


def api(run, method, path, body=None):
    if run.child is None or not run.origin:
        raise ValueError('Verified live owned backend required')
    client = http.client.HTTPConnection('127.0.0.1', int(run.origin.rsplit(':', 1)[1]), timeout=60)
    try:
        client.request(
            method,
            path,
            None if body is None else json.dumps(body),
            {'Content-Type': 'application/json'},
        )
        reply = client.getresponse()
        raw = reply.read(64 * 1024 + 1)
        if reply.status != 200 or len(raw) > 64 * 1024:
            private_json(
                run.root / ('api-failure-' + str(uuid.uuid4()) + '.json'),
                {'path': path, 'status': reply.status, 'body': raw[:2048].decode(errors='replace')},
            )
            raise ValueError('Owned API failed: %s %d' % (path, reply.status))
        return raw
    finally:
        client.close()


def control(run):
    with contextlib.closing(readonly(run.database)) as db:
        failures, retry_at, reason = db.execute(
            'select failures,retry_at,reason from summary_control where id=1'
        ).fetchone()
        finished = db.execute(
            "select max(finished_at) from summary_attempt where outcome='summary_provider_failure'"
        ).fetchone()[0]
    return {'failures': failures, 'retryAt': retry_at, 'reason': reason, 'finished': finished}


def wait_for(label, predicate, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.5)
    raise TimeoutError('Deadline: ' + label)


def expect_failure(run, provider, ordinal):
    """Wait for summary failure N and verify its short or hourly delay."""
    wait_for(
        'summary failure %d' % ordinal,
        lambda: (
            provider.count('summary') >= ordinal
            and control(run)['failures'] == ordinal
            and control(run)['reason'] == 'summary_provider_failure'
        ),
        180,
    )
    if provider.count('summary') != ordinal:
        raise ValueError('Extra summary request before scheduled retry')
    value = control(run)
    expected = BACKOFF_MS[ordinal - 1] if ordinal <= len(BACKOFF_MS) else 3_600_000
    delay = value['retryAt'] - value['finished']
    if not expected <= delay <= expected + JITTER_MS:
        raise ValueError('Unexpected backoff for failure %d: %d ms' % (ordinal, delay))
    return {'failure': ordinal, 'delayMs': delay, 'retryAt': value['retryAt']}


def fast_forward(run):
    """Make an already-verified retry due on the stopped copy and let debounce elapse."""
    if run.child is not None or run.database.parent != run.root:
        raise ValueError('Stopped exclusive run copy required')
    with contextlib.closing(sqlite3.connect(run.database)) as db:
        if db.execute('select retry_at from summary_control where id=1').fetchone()[0] in (
            0,
            PARKED,
        ):
            raise ValueError('Only a scheduled retry may be fast-forwarded')
        db.execute('update summary_control set retry_at=1 where id=1')
        db.commit()
    time.sleep(2)


def header(run, action='observe'):
    return run.command({'type': 'titleMemory', 'action': action})


def wait_header(run, label, predicate):
    return wait_for(label, lambda: (lambda v: v if predicate(v) else None)(header(run)), 20)


def failure_records(run):
    directory = run.root / 'app-data/diagnostics'
    path = directory / 'provider-failures.jsonl'
    info = path.lstat()
    if (
        stat.S_IMODE(directory.lstat().st_mode) != 0o700
        or not stat.S_ISREG(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o600
    ):
        raise ValueError('Diagnostics record is not owner-private')
    raw = path.read_text()
    if any(text in raw for text in [PROMPT, ANSWER, TITLE, SUMMARY, 'authored unavailable']):
        raise ValueError('Diagnostics record leaked content')
    records = [json.loads(line) for line in raw.splitlines()]
    if any(not set(record) <= RECORD_FIELDS for record in records):
        raise ValueError('Diagnostics record field outside allowlist')
    summary = sorted(
        ((r['purpose'], r['attempt'], r['outcome']) for r in records),
        key=lambda item: item[0] != 'title',
    )
    expected = [
        ('title', 1, 'retry_scheduled'),
        ('title', 2, 'excerpt_kept'),
        ('summary', 1, 'retry_scheduled'),
        ('summary', 2, 'retry_scheduled'),
        ('summary', 3, 'retry_scheduled'),
        ('summary', 4, 'retry_scheduled'),
        ('summary', 5, 'retry_scheduled'),
    ]
    if summary != expected or any(
        (r['category'], r.get('status'), r['provider'], r['modelId'])
        != ('http_503', 503, 'ollama', MEMORY_MODEL)
        for r in records
    ):
        raise ValueError('Diagnostics records do not match the authored failures')
    return {'path': str(path), 'records': summary, 'mode': '0600', 'directoryMode': '0700'}


def scenario(run, provider):
    evidence = {'backoff': []}
    configure(run, provider)
    run.start(run.binary)
    api(run, 'PATCH', '/api/model-settings', {'modelId': 'entry_legacy_ollama'})
    conversation = 't0435-title-memory-' + str(uuid.uuid4())
    reply = json.loads(
        api(
            run,
            'POST',
            '/api/chat',
            {'conversationId': conversation, 'message': PROMPT, 'stream': False},
        )
    )
    if reply['assistant']['content'] != ANSWER:
        raise ValueError('Authored answer mismatch')
    api(run, 'PUT', '/api/conversations/selection', {'conversationId': conversation})
    wait_for('title retry settled', lambda: provider.count('title') == TITLE_FAILURES, 30)
    time.sleep(1)
    with contextlib.closing(readonly(run.database)) as db:
        title, pending = db.execute(
            'select c.title,a.pending from conversation c join conversation_title_attempt a on a.conversation_id=c.id where c.id=?',
            (conversation,),
        ).fetchone()
    if title != PROMPT or pending != 0 or provider.count('title') != TITLE_FAILURES:
        raise ValueError(
            'Transient title failure did not get exactly one retry and keep the excerpt'
        )
    evidence['backoff'].append(expect_failure(run, provider, 1))
    evidence['backoff'].append(expect_failure(run, provider, 2))
    for ordinal in (3, 4):
        run.stop()
        fast_forward(run)
        run.start(run.binary)
        if ordinal == 3:
            if not provider.startup_attempt.wait(10):
                raise ValueError('Startup did not start the overdue memory request')
            observed = json.loads(api(run, 'GET', '/api/cross-chat-summary'))
            if observed['processing']['state'] != 'running':
                raise ValueError('App did not become ready while the provider response was held')
            evidence['readyWhileProviderHeld'] = True
            provider.release_startup_attempt.set()
        evidence['backoff'].append(expect_failure(run, provider, ordinal))
    run.stop()
    run.start(run.binary)
    run.command({'type': 'setViewport', 'preset': 'wide'})
    waiting = wait_header(
        run,
        'hourly notice and title action',
        lambda v: (
            v['noticeVisible'] and v['attention'] and v['titleAction'] and v['authoredExcerpt']
        ),
    )
    captures = []
    for preset in ('wide', 'narrow'):
        run.command({'type': 'setViewport', 'preset': preset})
        observed = wait_header(
            run, 'header ' + preset, lambda v: v['noticeVisible'] and v['attention']
        )
        if not observed['contained']:
            raise ValueError('Chat header overflows the viewport')
        captures.append(
            {
                'preset': preset,
                **run.command({'type': 'captureView', 'view': 'chat-header', 'preset': preset}),
            }
        )
    run.command({'type': 'setViewport', 'preset': 'wide'})
    time.sleep(3)
    if (
        provider.count('summary') != 4
        or control(run)['retryAt'] != evidence['backoff'][-1]['retryAt']
    ):
        raise ValueError('Restart or passive surface advanced the hourly wait')
    run.stop()
    fast_forward(run)
    run.start(run.binary)
    evidence['backoff'].append(expect_failure(run, provider, SUMMARY_FAILURES))
    wait_header(run, 'hourly notice after automatic retry', lambda v: v['noticeRetryEnabled'])
    header(run, 'generate-title')
    wait_for('generated title', lambda: provider.count('title') == TITLE_FAILURES + 1, 20)
    wait_header(
        run, 'title action settled', lambda v: not v['titleAction'] and not v['titleRunning']
    )
    with contextlib.closing(readonly(run.database)) as db:
        if db.execute('select title from conversation where id=?', (conversation,)).fetchone() != (
            TITLE,
        ):
            raise ValueError('Explicit Generate title did not replace the excerpt')
    header(run, 'memory-retry')
    wait_for('memory retry', lambda: provider.count('summary') == SUMMARY_FAILURES + 1, 60)
    wait_for(
        'memory published',
        lambda: (lambda c: c['failures'] == 0 and c['reason'] is None)(control(run)),
        30,
    )
    cleared = wait_header(
        run, 'notice cleared', lambda v: not v['noticeVisible'] and not v['attention']
    )
    evidence.update(
        {
            'conversation': conversation,
            'titleCalls': [c['status'] for c in provider.calls['title']],
            'summaryCalls': [c['status'] for c in provider.calls['summary']],
            'hourlyObservation': waiting,
            'afterRetryObservation': cleared,
            'captures': captures,
            'diagnostics': failure_records(run),
            'fastForward': 'The 5/30-minute and first hourly waits were made due on the stopped run copy after verifying each delay. The 1-minute wait ran on the real schedule. No clock or scheduler patch.',
        }
    )
    return evidence


@resources.invocation
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--bundle', required=True)
    parser.set_defaults(
        task_id='T0435', input_file=None, grant_file=None, provenance_file=None, anchor=None
    )
    args = parser.parse_args()
    os.umask(0o077)
    scratch = private_directory(resources.configure(canonical(args.scratch)))
    prepared = prepare(scratch, args, 'ordinary')
    bundle = canonical(args.bundle)
    source = source_identity()
    receipt = {
        'scenario': 'T0567 authored title retry and automatic hourly memory recovery',
        'passed': False,
        'privateInputs': 'none',
        'realServices': 'not exercised; owned loopback provider',
    }
    run = observer = provider = None
    with ordinary_preparation(REPO, bundle, source, scratch) as (verified, inventory):
        try:
            run = OrdinaryRun(
                scratch, prepared.database, source, bundle, inventory, verified=verified
            )
            run.before_start = prepared.verify_current
            provider = FailingProvider()
            observer = Observer(scratch, preparation_locked=True)
            run.observer = observer
            try:
                receipt['evidence'] = scenario(run, provider)
            finally:
                receipt['providerRefusals'] = provider.refusals
            if (
                source_identity() != source
                or audit(bundle) != inventory
                or audit(run.bundle) != inventory
            ):
                raise ValueError('Source/artifact changed')
            receipt.update({'source': source, 'runId': run.id, 'passed': True})
        finally:
            with resources.preserve_failure():
                errors = []
                for owner in [run, provider]:
                    if owner:
                        try:
                            owner.stop()
                        except Exception as error:
                            errors.append(type(error).__name__ + ': owned shutdown failed')
                if observer:
                    receipt['noninterference'] = observer.stop(run.pids)
                prepared.verify_current()
                receipt['inputUnchanged'] = True
                receipt['shutdownErrors'] = errors
                receipt['passed'] = receipt['passed'] and not errors
                path = Path(scratch) / ('title-memory-receipt-' + str(uuid.uuid4()) + '.json')
                private_json(path, receipt)
                print(json.dumps({'passed': receipt['passed'], 'receipt': str(path)}))
                if not receipt['passed']:
                    raise RuntimeError('Title/memory smoke incomplete; evidence retained')


if __name__ == '__main__':

    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned title/memory smoke interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    main()
