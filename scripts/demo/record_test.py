"""Recorder against an owned loopback fake upstream; the key must never be persisted."""

import contextlib
import http.client
import io
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import record
from chat_replay import Replay, load_script
from record import RecorderError, RecorderServer, Recording

KEY = 'sk-demo-secret-key-1234567890'


class FakeUpstream:
    """Owned loopback stand-in for a paid provider; records what it was sent."""

    def __init__(self, replies, redirect=False):
        self.requests = []
        owner = self
        queue = list(replies)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers['Content-Length']))
                owner.requests.append(
                    {'path': self.path, 'auth': self.headers.get('Authorization'), 'body': raw}
                )
                if redirect:
                    self.send_response(302)
                    self.send_header('Location', 'https://elsewhere.example/v1')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                payload = json.dumps(queue.pop(0)).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return 'http://127.0.0.1:%d/v1' % self.server.server_address[1]

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


def completion(message):
    return {'choices': [{'index': 0, 'message': message, 'finish_reason': 'stop'}]}


def tool_message(name, arguments):
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {
                'id': 'call_1',
                'type': 'function',
                'function': {'name': name, 'arguments': json.dumps(arguments)},
            }
        ],
    }


def ask(server, question, extra=None):
    body = {
        'model': 'm',
        'messages': [
            {'role': 'system', 'content': 'policy'},
            {'role': 'user', 'content': question},
            *(extra or []),
        ],
    }
    connection = http.client.HTTPConnection(*server.server.server_address[:2], timeout=10)
    try:
        connection.request(
            'POST', '/v1/chat/completions', json.dumps(body), {'Content-Type': 'application/json'}
        )
        reply = connection.getresponse()
        return reply.status, reply.read()
    finally:
        connection.close()


class RecorderTests(unittest.TestCase):
    def test_records_steps_in_order_and_the_script_replays_the_same_way(self):
        upstream = FakeUpstream(
            [
                completion(tool_message('getActivityDashboard', {'garminId': 'demo-a'})),
                completion({'role': 'assistant', 'content': 'A steady aerobic day.'}),
            ]
        )
        recording = Recording('captured')
        server = RecorderServer(record.parse_upstream(upstream.url, True), KEY, recording).start()
        try:
            status, raw = ask(server, 'How was my ridge hike?')
            self.assertEqual(status, 200)
            self.assertEqual(
                json.loads(raw)['choices'][0]['message']['tool_calls'][0]['id'], 'call_1'
            )
            ask(server, 'How was my ridge hike?', [{'role': 'tool', 'content': '{}'}])
        finally:
            server.stop()
            upstream.stop()
        script = recording.script()
        self.assertEqual(script['turns'][0]['match'], {'equals': 'How was my ridge hike?'})
        self.assertEqual(
            script['turns'][0]['steps'],
            [
                {
                    'toolCalls': [
                        {'name': 'getActivityDashboard', 'arguments': {'garminId': 'demo-a'}}
                    ]
                },
                {'text': 'A steady aerobic day.'},
            ],
        )
        replay = Replay(load_script(script))
        _, first, _ = replay.answer(
            {'model': 'm', 'messages': [{'role': 'user', 'content': 'How was my ridge hike?'}]}
        )
        _, last, _ = replay.answer(
            {'model': 'm', 'messages': [{'role': 'user', 'content': 'How was my ridge hike?'}]}
        )
        self.assertEqual(
            first['choices'][0]['message']['tool_calls'][0]['function']['name'],
            'getActivityDashboard',
        )
        self.assertEqual(last['choices'][0]['message']['content'], 'A steady aerobic day.')

    def test_forwards_the_request_unchanged_and_the_key_never_reaches_any_output(self):
        upstream = FakeUpstream([completion({'role': 'assistant', 'content': 'ok'})])
        recording = Recording('quiet')
        server = RecorderServer(record.parse_upstream(upstream.url, True), KEY, recording).start()
        try:
            ask(server, 'Hello there')
        finally:
            server.stop()
            upstream.stop()
        sent = upstream.requests[0]
        self.assertEqual(sent['path'], '/v1/chat/completions')
        self.assertEqual(sent['auth'], 'Bearer ' + KEY)
        self.assertEqual(json.loads(sent['body'])['messages'][1]['content'], 'Hello there')
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'recorded.json'
            record.write_script(target, recording.script())
            self.assertNotIn(KEY, target.read_text())
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                record.write_script(target, recording.script())
        self.assertNotIn(KEY, json.dumps(recording.script()))

    def test_upstream_redirect_and_unreadable_answers_are_refused_not_followed(self):
        upstream = FakeUpstream([], redirect=True)
        recording = Recording('r')
        server = RecorderServer(record.parse_upstream(upstream.url, True), KEY, recording).start()
        try:
            status, raw = ask(server, 'Hi')
        finally:
            server.stop()
            upstream.stop()
        self.assertEqual(status, 502)
        self.assertEqual(recording.script()['turns'], [])
        self.assertNotIn(KEY.encode(), raw)

    def test_streaming_requests_and_non_loopback_binds_refuse(self):
        recording = Recording('s')
        server = RecorderServer(
            record.parse_upstream('https://api.example.com/v1'), KEY, recording
        ).start()
        try:
            connection = http.client.HTTPConnection(*server.server.server_address[:2], timeout=5)
            body = {'model': 'm', 'stream': True, 'messages': [{'role': 'user', 'content': 'x'}]}
            connection.request('POST', '/v1/chat/completions', json.dumps(body))
            self.assertEqual(connection.getresponse().status, 400)
            connection.close()
        finally:
            server.stop()
        for host in ['0.0.0.0', '10.0.0.4', 'example.com']:
            with self.assertRaises(ValueError):
                RecorderServer(
                    record.parse_upstream('https://api.example.com/v1'), KEY, recording, host=host
                )

    def test_upstream_url_rules(self):
        for bad in [
            'http://api.example.com/v1',
            'ftp://api.example.com',
            'https://user:pw@api.example.com/v1',
            'https://api.example.com/v1?key=1',
            'api.example.com',
        ]:
            with self.assertRaises(RecorderError, msg=bad):
                record.parse_upstream(bad)
        with self.assertRaises(ValueError):
            record.parse_upstream('http://api.example.com/v1', allow_loopback_http=True)
        self.assertEqual(record.parse_upstream('http://127.0.0.1:9/v1', True).port, 9)

    def test_missing_key_refuses_and_key_is_read_from_env_or_stdin(self):
        class Pipe(io.StringIO):
            def isatty(self):
                return False

        self.assertEqual(record.read_key({'K': ' abc '}, Pipe(), 'K'), 'abc')
        self.assertEqual(record.read_key({}, Pipe('piped\n'), 'K'), 'piped')
        with self.assertRaises(RecorderError):
            record.read_key({}, Pipe(''), 'K')

    def test_main_refuses_without_a_key_or_with_an_existing_output(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / 'new.json'
            errors = io.StringIO()
            with contextlib.redirect_stderr(errors):
                code = record.main(
                    ['--upstream', 'https://api.example.com/v1', '--model', 'm', '--out', str(out)],
                    environ={},
                    stdin=io.StringIO(''),
                )
            self.assertEqual(code, 2)
            self.assertIn('key is required', errors.getvalue())
            out.write_text('{}')
            with contextlib.redirect_stderr(errors):
                code = record.main(
                    ['--upstream', 'https://api.example.com/v1', '--model', 'm', '--out', str(out)],
                    environ={'DEMO_RECORD_API_KEY': KEY},
                )
            self.assertEqual(code, 2)
            self.assertNotIn(KEY, errors.getvalue())
            self.assertEqual(out.read_text(), '{}')

    def test_slug_names_are_stable_and_unique(self):
        taken = set()
        first = record.slug_for('How was my ridge hike?', taken)
        taken.add(first)
        self.assertEqual(first, 'how-was-my-ridge-hike')
        self.assertEqual(
            record.slug_for('How was my ridge hike?', taken), 'how-was-my-ridge-hike-2'
        )
        self.assertEqual(record.slug_for('???', set()), 'turn')


if __name__ == '__main__':
    unittest.main()
