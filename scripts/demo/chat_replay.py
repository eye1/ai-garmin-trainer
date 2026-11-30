"""Loopback OpenAI-compatible chat replay for demo fixtures. Never makes a network call.

A script (``demo-fixtures/chat/<name>.json``) is an ordered list of turns. A turn
matches the latest user text and answers with ordered steps: tool calls that the
app executes for real against the demo database, then text. A request that no
turn matches gets an explicit HTTP error, never a live fallback.
"""

import hashlib
import ipaddress
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCHEMA_VERSION = 1
CHAT_PATH = '/v1/chat/completions'
# Same request guards as the authored chat smoke handler (path, size, 5 s socket
# deadline, no transfer encoding). Demo histories run longer, hence 1 MiB.
MAX_BODY_BYTES = 1024 * 1024
SOCKET_TIMEOUT_SECONDS = 5
MAX_DELAY_MS = 30_000
TITLE_MARKER = 'concise descriptive chat title'
NO_MATCH_STATUS = 422


class ScriptError(ValueError):
    """A script file that cannot be replayed; the message names the field."""


def _exact_keys(value, required, optional, where):
    if not isinstance(value, dict):
        raise ScriptError(where + ': object required')
    unknown = set(value) - set(required) - set(optional)
    if unknown:
        raise ScriptError(where + ': unknown key ' + ', '.join(sorted(unknown)))
    missing = set(required) - set(value)
    if missing:
        raise ScriptError(where + ': missing key ' + ', '.join(sorted(missing)))


def _text(value, where, limit=30_000):
    if not isinstance(value, str) or not value or len(value) > limit:
        raise ScriptError(where + ': non-empty text of at most %d characters required' % limit)
    return value


def _delay(step, where):
    delay = step.get('delayMs', 0)
    if type(delay) is not int or not 0 <= delay <= MAX_DELAY_MS:
        raise ScriptError(where + '.delayMs: whole milliseconds from 0 to %d' % MAX_DELAY_MS)
    return delay


def _matcher(match, where):
    _exact_keys(match, (), ('equals', 'contains', 'regex'), where)
    if len(match) != 1:
        raise ScriptError(where + ': give exactly one of equals, contains or regex')
    kind, value = next(iter(match.items()))
    _text(value, where + '.' + kind, 2000)
    if kind == 'regex':
        try:
            return re.compile(value, re.IGNORECASE).search
        except re.error as error:
            raise ScriptError(where + '.regex: invalid regular expression (%s)' % error) from error
    if kind == 'equals':
        return lambda text: text.strip().casefold() == value.strip().casefold()
    return lambda text: value.casefold() in text.casefold()


def _step(step, where):
    if isinstance(step, dict) and 'toolCalls' in step:
        _exact_keys(step, ('toolCalls',), ('delayMs',), where)
        calls = step['toolCalls']
        if not isinstance(calls, list) or not 1 <= len(calls) <= 8:
            raise ScriptError(where + '.toolCalls: 1 to 8 calls required')
        for index, call in enumerate(calls):
            _exact_keys(call, ('name', 'arguments'), (), where + '.toolCalls[%d]' % index)
            _text(call['name'], where + '.toolCalls[%d].name' % index, 100)
            if not isinstance(call['arguments'], dict):
                raise ScriptError(where + '.toolCalls[%d].arguments: object required' % index)
        return {'kind': 'tools', 'calls': calls, 'delay': _delay(step, where)}
    _exact_keys(step, ('text',), ('delayMs',), where)
    return {
        'kind': 'text',
        'text': _text(step['text'], where + '.text'),
        'delay': _delay(step, where),
    }


def load_script(path_or_value):
    """Validated replay script from a file path or an already parsed object."""
    if isinstance(path_or_value, (str, Path)):
        try:
            value = json.loads(Path(path_or_value).read_text())
        except (OSError, json.JSONDecodeError) as error:
            raise ScriptError('%s: unreadable script (%s)' % (path_or_value, error)) from error
    else:
        value = path_or_value
    _exact_keys(value, ('schemaVersion', 'name', 'turns'), (), 'script')
    if value['schemaVersion'] != SCHEMA_VERSION:
        raise ScriptError('script.schemaVersion: %d required' % SCHEMA_VERSION)
    turns = value['turns']
    if not isinstance(turns, list) or not 1 <= len(turns) <= 200:
        raise ScriptError('script.turns: 1 to 200 turns required')
    parsed, seen = [], set()
    for index, turn in enumerate(turns):
        where = 'turns[%d]' % index
        _exact_keys(turn, ('id', 'match', 'steps'), (), where)
        turn_id = _text(turn['id'], where + '.id', 64)
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]*', turn_id) or turn_id in seen:
            raise ScriptError(where + '.id: unique lowercase slug required')
        seen.add(turn_id)
        steps = turn['steps']
        if not isinstance(steps, list) or not 1 <= len(steps) <= 30:
            raise ScriptError(where + '.steps: 1 to 30 steps required')
        parsed.append(
            {
                'id': turn_id,
                'matches': _matcher(turn['match'], where + '.match'),
                'steps': [_step(step, where + '.steps[%d]' % n) for n, step in enumerate(steps)],
            }
        )
    return {'name': value['name'], 'turns': parsed}


def message_text(message):
    content = message.get('content')
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return '\n'.join(
            part.get('text', '')
            for part in content
            if isinstance(part, dict) and part.get('type') == 'text'
        )
    return ''


def latest_user_text(body):
    """The latest user message: the prompt follows the server-grounding message."""
    messages = body.get('messages')
    if not isinstance(messages, list):
        raise ValueError('messages required')
    for index in range(len(messages) - 1, -1, -1):
        if isinstance(messages[index], dict) and messages[index].get('role') == 'user':
            return message_text(messages[index]), messages[index + 1 :]
    raise ValueError('a user message is required')


def is_title_request(body):
    return any(
        isinstance(message, dict)
        and message.get('role') in ('system', 'developer')
        and TITLE_MARKER in message_text(message)
        for message in body.get('messages', [])
    )


def call_id(turn_id, step, index):
    return 'demo-%s-%d-%d' % (turn_id, step, index)


def echoed_step(turn_id, after):
    """Highest scripted step whose tool-call id the app echoed back, or -1."""
    prefix, highest = 'demo-%s-' % turn_id, -1
    for message in after:
        for call in message.get('tool_calls') or []:
            identifier = call.get('id', '') if isinstance(call, dict) else ''
            if identifier.startswith(prefix):
                tail = identifier[len(prefix) :].split('-')
                if len(tail) == 2 and tail[0].isdigit():
                    highest = max(highest, int(tail[0]))
    return highest


def completion(model, message, finish):
    return {
        'id': 'demo-replay',
        'object': 'chat.completion',
        'created': 1,
        'model': model,
        'choices': [{'index': 0, 'finish_reason': finish, 'message': message}],
        'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2},
    }


class Replay:
    """Deterministic matching; the first matching turn in script order wins."""

    def __init__(self, script):
        self.script = script
        self.lock = threading.Lock()
        self.position = {}  # fallback counters when the app echoes no tool-call ids
        self.log = []  # bounded request outcomes for the caller, never request bodies

    def answer(self, body):
        """(status, payload, delay_ms) for one parsed request body."""
        model = str(body.get('model', 'demo'))
        if body.get('stream') is True:
            return 400, error_body('demo_stream_unsupported', 'Streaming is not implemented.'), 0
        if is_title_request(body):
            text, _ = latest_user_text(body)
            title = ' '.join(text.split())[:60] or 'Demo chat'
            return (
                200,
                completion(
                    model, {'role': 'assistant', 'content': json.dumps({'title': title})}, 'stop'
                ),
                0,
            )
        text, after = latest_user_text(body)
        turn = next((t for t in self.script['turns'] if t['matches'](text)), None)
        if turn is None:
            self._record('no-match', None, None)
            return (
                NO_MATCH_STATUS,
                error_body(
                    'demo_script_no_match',
                    'No scripted answer matches this question. Edit the chat script or ask a scripted question.',
                ),
                0,
            )
        key = hashlib.sha256((turn['id'] + '\0' + text).encode()).hexdigest()
        with self.lock:
            echoed = echoed_step(turn['id'], after)
            # The app echoes tool-call ids only on linked-history requests. Otherwise
            # the position per question advances per request and resets on a text step.
            index = echoed + 1 if echoed >= 0 else self.position.get(key, 0)
            step = turn['steps'][index] if index < len(turn['steps']) else None
            if step is None or step['kind'] == 'text':
                self.position.pop(key, None)
            else:
                self.position[key] = index + 1
        if index >= len(turn['steps']):
            self._record('exhausted', turn['id'], index)
            return (
                NO_MATCH_STATUS,
                error_body(
                    'demo_script_exhausted',
                    'The script for "%s" has no step %d; end a turn with a text step.'
                    % (turn['id'], index + 1),
                ),
                0,
            )
        self._record('served', turn['id'], index)
        if step['kind'] == 'text':
            return (
                200,
                completion(model, {'role': 'assistant', 'content': step['text']}, 'stop'),
                step['delay'],
            )
        message = {
            'role': 'assistant',
            'content': None,
            'tool_calls': [
                {
                    'id': call_id(turn['id'], index, number),
                    'type': 'function',
                    'function': {'name': call['name'], 'arguments': json.dumps(call['arguments'])},
                }
                for number, call in enumerate(step['calls'])
            ],
        }
        return 200, completion(model, message, 'tool_calls'), step['delay']

    def _record(self, outcome, turn_id, index):
        self.log.append({'outcome': outcome, 'turn': turn_id, 'step': index})
        del self.log[:-200]


def error_body(kind, message):
    return {'error': {'type': kind, 'message': message}}


def require_loopback(host):
    try:
        if not ipaddress.ip_address(host).is_loopback:
            raise ValueError
    except ValueError as error:
        raise ValueError('Replay and recorder bind only to a loopback address') from error


class ReplayServer:
    """Threaded loopback server; port 0 picks a free port."""

    def __init__(self, script, host='127.0.0.1', port=0, sleep=time.sleep):
        require_loopback(host)
        self.replay = Replay(script)
        replay = self.replay

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def reply(self, status, payload):
                raw = json.dumps(payload).encode()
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
                try:
                    body = json.loads(self.rfile.read(int(length)))
                    if not isinstance(body, dict):
                        raise ValueError
                    status, payload, delay = replay.answer(body)
                except (ValueError, TypeError, KeyError):
                    self.send_error(400)
                    return
                if delay:
                    sleep(delay / 1000)
                self.reply(status, payload)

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
        if self.thread.is_alive():
            raise RuntimeError('Replay server did not settle')
