#!/usr/bin/env python3
"""Loopback recording proxy: one real model run becomes an editable demo chat script.

Point the app's Ollama base URL at the printed loopback address. Each completion
request is forwarded unchanged to the operator-chosen OpenAI-compatible upstream;
its model answer is written, in order, as steps of a script turn matched on the
user's question. The upstream key is read from an environment variable or stdin
at run time only. It is never written to a file, a script or a log.
"""

import argparse
import getpass
import http.client
import json
import os
import re
import signal
import ssl
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from chat_replay import (
    CHAT_PATH,
    MAX_BODY_BYTES,
    SCHEMA_VERSION,
    SOCKET_TIMEOUT_SECONDS,
    is_title_request,
    latest_user_text,
    require_loopback,
)

UPSTREAM_TIMEOUT_SECONDS = 120
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
SLUG = re.compile(r'[^a-z0-9]+')


class RecorderError(ValueError):
    pass


def parse_upstream(value, allow_loopback_http=False):
    """An https base URL with a host; plain http only for an owned loopback test upstream."""
    parsed = urllib.parse.urlsplit(value)
    secure = parsed.scheme == 'https'
    if not (secure or (allow_loopback_http and parsed.scheme == 'http')) or not parsed.hostname:
        raise RecorderError(
            '--upstream must be an https base URL such as https://api.example.com/v1'
        )
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise RecorderError('--upstream must not carry credentials, a query or a fragment')
    if parsed.scheme == 'http':
        require_loopback(parsed.hostname)
    return parsed


def read_key(environ, stdin, variable, prompt=getpass.getpass):
    """The key from the named environment variable, else one line from stdin. Never stored."""
    key = environ.get(variable, '').strip() if variable else ''
    if not key:
        key = (
            prompt('Upstream API key (not stored): ') if stdin.isatty() else stdin.readline()
        ).strip()
    if not key:
        raise RecorderError('A key is required: set the --key-env variable or pipe it on stdin')
    return key


def slug_for(text, taken):
    base = SLUG.sub('-', text.lower()).strip('-')[:48].rstrip('-') or 'turn'
    candidate, number = base, 2
    while candidate in taken:
        candidate = '%s-%d' % (base[:44], number)
        number += 1
    return candidate


def model_step(message):
    """One script step from an upstream assistant message, or None for an empty one."""
    calls = message.get('tool_calls') or []
    if calls:
        out = []
        for call in calls:
            function = call.get('function') or {}
            try:
                arguments = json.loads(function.get('arguments') or '{}')
            except json.JSONDecodeError as error:
                raise RecorderError('Upstream sent unreadable tool-call arguments') from error
            if not isinstance(arguments, dict):
                raise RecorderError('Upstream sent non-object tool-call arguments')
            out.append({'name': str(function.get('name', '')), 'arguments': arguments})
        return {'toolCalls': out}
    text = message.get('content')
    return {'text': text} if isinstance(text, str) and text.strip() else None


class Recording:
    """Groups consecutive model answers under the user question that caused them."""

    def __init__(self, name):
        self.name = name
        self.lock = threading.Lock()
        self.turns = []  # {'question': str, 'steps': []}

    def add(self, question, step):
        with self.lock:
            if not self.turns or self.turns[-1]['question'] != question:
                self.turns.append({'question': question, 'steps': []})
            self.turns[-1]['steps'].append(step)

    def script(self):
        with self.lock:
            taken, turns = set(), []
            for turn in self.turns:
                identifier = slug_for(turn['question'], taken)
                taken.add(identifier)
                turns.append(
                    {
                        'id': identifier,
                        'match': {'equals': turn['question'].strip()[:2000]},
                        'steps': turn['steps'][:30],
                    }
                )
            return {'schemaVersion': SCHEMA_VERSION, 'name': self.name, 'turns': turns}


def forward(upstream, key, body):
    """POST the unchanged body upstream. Redirects are refused, never followed."""
    opener = (
        http.client.HTTPSConnection(
            upstream.hostname,
            upstream.port or 443,
            timeout=UPSTREAM_TIMEOUT_SECONDS,
            context=ssl.create_default_context(),
        )
        if upstream.scheme == 'https'
        else http.client.HTTPConnection(
            upstream.hostname, upstream.port or 80, timeout=UPSTREAM_TIMEOUT_SECONDS
        )
    )
    try:
        path = upstream.path.rstrip('/') + '/chat/completions'
        opener.request(
            'POST',
            path,
            body,
            {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + key,
                'Content-Length': str(len(body)),
            },
        )
        reply = opener.getresponse()
        raw = reply.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise RecorderError('Upstream response exceeded the recorder bound')
        if 300 <= reply.status < 400:
            raise RecorderError(
                'Upstream redirected (HTTP %d); redirects are refused' % reply.status
            )
        return reply.status, raw
    finally:
        opener.close()


class RecorderServer:
    def __init__(self, upstream, key, recording, host='127.0.0.1', port=0):
        require_loopback(host)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def fail(self, status, message):
                raw = json.dumps({'error': {'type': 'demo_recorder', 'message': message}}).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                self.connection.settimeout(SOCKET_TIMEOUT_SECONDS)
                length = self.headers.get('Content-Length', '')
                if (
                    self.path != CHAT_PATH
                    or not length.isdigit()
                    or not 0 < int(length) <= MAX_BODY_BYTES
                    or self.headers.get('Transfer-Encoding')
                ):
                    self.send_error(400)
                    return
                body = self.rfile.read(int(length))
                try:
                    request = json.loads(body)
                    question, _ = latest_user_text(request)
                    if request.get('stream') is True:
                        raise RecorderError('Streaming requests cannot be recorded')
                except (ValueError, TypeError, RecorderError) as error:
                    self.fail(400, str(error) or 'Unreadable request')
                    return
                try:
                    status, raw = forward(upstream, key, body)
                except (OSError, http.client.HTTPException, RecorderError) as error:
                    self.fail(502, type(error).__name__)
                    return
                if status == 200 and not is_title_request(request):
                    try:
                        message = json.loads(raw)['choices'][0]['message']
                        step = model_step(message)
                    except (ValueError, KeyError, IndexError, TypeError, RecorderError):
                        self.fail(502, 'Upstream answer was not a readable completion')
                        return
                    if step:
                        recording.add(question, step)
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer((host, port), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def base_url(self):
        host, port = self.server.server_address[:2]
        return 'http://%s:%d/v1' % (host, port)

    def start(self):
        self.thread.start()
        return self

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)


def write_script(path, script):
    """Exclusive private file; an existing destination refuses."""
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'w') as output:
        json.dump(script, output, indent=2, ensure_ascii=False)
        output.write('\n')


def main(argv=None, environ=None, stdin=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--upstream', required=True, help='https base URL of an OpenAI-compatible API'
    )
    parser.add_argument(
        '--model', required=True, help='model id the app will send (recorded as a label only)'
    )
    parser.add_argument('--out', required=True, type=Path, help='new script file to write')
    parser.add_argument(
        '--key-env', default='DEMO_RECORD_API_KEY', help='environment variable holding the key'
    )
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument(
        '--allow-loopback-http',
        action='store_true',
        help='permit a plain-http loopback upstream (an owned local test double); never a remote host',
    )
    args = parser.parse_args(argv)
    try:
        if not re.fullmatch(r'[A-Za-z0-9._:/-]{1,256}', args.model):
            raise RecorderError('--model must be a plain model id')
        upstream = parse_upstream(args.upstream, allow_loopback_http=args.allow_loopback_http)
        if args.out.exists() or args.out.is_symlink():
            raise RecorderError('--out already exists; the recorder never overwrites')
        if not args.out.parent.is_dir():
            raise RecorderError('--out directory does not exist')
        key = read_key(
            environ if environ is not None else os.environ, stdin or sys.stdin, args.key_env
        )
    except RecorderError as error:
        print('demo:record refused: %s' % error, file=sys.stderr)
        return 2
    name = SLUG.sub('-', args.out.stem.lower()).strip('-')[:64] or 'recorded'
    recording = Recording(name)
    server = RecorderServer(upstream, key, recording, port=args.port).start()
    done = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: done.set())
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    print(
        json.dumps({'recording': server.base_url, 'upstream': args.upstream, 'model': args.model}),
        flush=True,
    )
    done.wait()
    server.stop()
    script = recording.script()
    if not script['turns']:
        print('Nothing recorded; no file written.', file=sys.stderr)
        return 1
    write_script(args.out, script)
    print(json.dumps({'written': str(args.out), 'turns': len(script['turns'])}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
