"""Replay matching, tool-step order, no-match errors and loopback-only binding."""

import http.client
import json
import unittest

import chat_replay
from chat_replay import Replay, ReplayServer, ScriptError, load_script

SCRIPT = {
    'schemaVersion': 1,
    'name': 'unit',
    'turns': [
        {
            'id': 'ridge',
            'match': {'contains': 'ridge hike'},
            'steps': [
                {
                    'toolCalls': [
                        {'name': 'verifyActivityReference', 'arguments': {'garminId': 'demo-a'}}
                    ]
                },
                {
                    'toolCalls': [
                        {'name': 'getActivityDashboard', 'arguments': {'garminId': 'demo-a'}},
                        {'name': 'analyzeActivityTerrain', 'arguments': {'garminId': 'demo-a'}},
                    ],
                    'delayMs': 40,
                },
                {'text': 'Steady day.'},
            ],
        },
        {'id': 'exact', 'match': {'equals': 'Hello'}, 'steps': [{'text': 'Hi there.'}]},
        {'id': 'pattern', 'match': {'regex': r'snow(board)?'}, 'steps': [{'text': 'Seven runs.'}]},
        {
            'id': 'broad',
            'match': {'contains': 'hike'},
            'steps': [{'text': 'never reached for ridge'}],
        },
    ],
}


def request(user, extra=None, system=None):
    messages = [{'role': 'system', 'content': system or 'policy'}]
    messages += [
        {'role': 'user', 'content': 'Fresh current-turn server grounding'},
        {'role': 'user', 'content': user},
    ]
    return {'model': 'demo', 'messages': messages + (extra or [])}


def echo(*ids):
    return [
        {
            'role': 'assistant',
            'tool_calls': [
                {'id': value, 'type': 'function', 'function': {'name': 'x', 'arguments': '{}'}}
            ],
        }
        for value in ids
    ]


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.replay = Replay(load_script(SCRIPT))

    def test_first_matching_turn_wins_and_tool_steps_run_in_order(self):
        status, first, _ = self.replay.answer(request('Tell me about the ridge hike'))
        calls = first['choices'][0]['message']['tool_calls']
        self.assertEqual(status, 200)
        self.assertEqual(first['choices'][0]['finish_reason'], 'tool_calls')
        self.assertEqual([c['function']['name'] for c in calls], ['verifyActivityReference'])
        self.assertEqual(json.loads(calls[0]['function']['arguments']), {'garminId': 'demo-a'})
        _, second, delay = self.replay.answer(
            request('Tell me about the ridge hike', echo(calls[0]['id']))
        )
        self.assertEqual(delay, 40)
        two = second['choices'][0]['message']['tool_calls']
        self.assertEqual(
            [c['function']['name'] for c in two], ['getActivityDashboard', 'analyzeActivityTerrain']
        )
        _, last, _ = self.replay.answer(
            request('Tell me about the ridge hike', echo(calls[0]['id'], two[1]['id']))
        )
        self.assertEqual(last['choices'][0]['message']['content'], 'Steady day.')
        self.assertEqual(last['choices'][0]['finish_reason'], 'stop')

    def test_position_advances_without_echoed_ids_and_resets_after_text(self):
        names = []
        for _ in range(3):
            _, body, _ = self.replay.answer(request('ridge hike'))
            message = body['choices'][0]['message']
            names.append(message['content'] or message['tool_calls'][0]['function']['name'])
        self.assertEqual(names, ['verifyActivityReference', 'getActivityDashboard', 'Steady day.'])
        _, again, _ = self.replay.answer(request('ridge hike'))
        self.assertEqual(
            again['choices'][0]['message']['tool_calls'][0]['function']['name'],
            'verifyActivityReference',
        )

    def test_matchers_are_case_insensitive_and_exact_means_whole_text(self):
        self.assertEqual(
            self.replay.answer(request('hello'))[1]['choices'][0]['message']['content'], 'Hi there.'
        )
        self.assertEqual(
            self.replay.answer(request('SNOWBOARD day?'))[1]['choices'][0]['message']['content'],
            'Seven runs.',
        )
        status, body, _ = self.replay.answer(request('Hello again'))
        self.assertEqual((status, body['error']['type']), (422, 'demo_script_no_match'))

    def test_no_match_is_an_explicit_error_and_never_a_fallback(self):
        status, body, delay = self.replay.answer(request('What is the weather?'))
        self.assertEqual(status, 422)
        self.assertEqual(body['error']['type'], 'demo_script_no_match')
        self.assertIn('No scripted answer', body['error']['message'])
        self.assertEqual(delay, 0)
        self.assertEqual(self.replay.log[-1]['outcome'], 'no-match')

    def test_stream_requests_are_refused_and_titles_never_consume_a_script(self):
        status, body, _ = self.replay.answer({**request('ridge hike'), 'stream': True})
        self.assertEqual((status, body['error']['type']), (400, 'demo_stream_unsupported'))
        for text in ['ridge hike', json.dumps({'firstPrompt': 'ridge hike'})]:
            title = request(
                text, system='Summarize as a concise descriptive chat title. Return JSON.'
            )
            _, reply, _ = self.replay.answer(title)
            self.assertEqual(
                json.loads(reply['choices'][0]['message']['content']), {'title': 'ridge hike'}
            )
        _, step, _ = self.replay.answer(request('ridge hike'))
        self.assertEqual(step['choices'][0]['finish_reason'], 'tool_calls')

    def test_script_errors_name_the_field(self):
        def broken(change):
            value = json.loads(json.dumps(SCRIPT))
            change(value)
            return value

        cases = [
            (lambda v: v.update(schemaVersion=2), 'schemaVersion'),
            (lambda v: v['turns'][0].update(extra=1), 'turns[0]: unknown key extra'),
            (
                lambda v: v['turns'][0]['match'].update(equals='x'),
                'turns[0].match: give exactly one',
            ),
            (lambda v: v['turns'][2]['match'].update(regex='('), 'turns[2].match.regex'),
            (lambda v: v['turns'][1].update(id=SCRIPT['turns'][0]['id']), 'turns[1].id'),
            (lambda v: v['turns'][0]['steps'][1].update(delayMs=99999), 'steps[1].delayMs'),
            (lambda v: v['turns'][0]['steps'][2].update(text=''), 'steps[2].text'),
            (
                lambda v: v['turns'][0]['steps'][0]['toolCalls'][0].pop('arguments'),
                'missing key arguments',
            ),
        ]
        for change, expected in cases:
            with self.assertRaises(ScriptError, msg=expected) as caught:
                load_script(broken(change))
            self.assertIn(expected, str(caught.exception))


class ServerTests(unittest.TestCase):
    def test_binds_loopback_only(self):
        for host in ['0.0.0.0', '192.168.1.5', 'example.com', '::ffff:10.0.0.1']:
            with self.assertRaises(ValueError):
                ReplayServer(load_script(SCRIPT), host=host)
        server = ReplayServer(load_script(SCRIPT)).start()
        try:
            self.assertTrue(server.base_url.startswith('http://127.0.0.1:'))
        finally:
            server.stop()

    def post(self, server, body, path='/v1/chat/completions', headers=None):
        connection = http.client.HTTPConnection(*server.server.server_address[:2], timeout=5)
        try:
            raw = body if isinstance(body, bytes) else json.dumps(body).encode()
            connection.request(
                'POST', path, raw, {'Content-Type': 'application/json', **(headers or {})}
            )
            reply = connection.getresponse()
            return reply.status, reply.read()
        finally:
            connection.close()

    def test_serves_scripted_completions_and_rejects_bad_requests(self):
        slept = []
        server = ReplayServer(load_script(SCRIPT), sleep=slept.append).start()
        try:
            status, raw = self.post(server, request('hello'))
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw)['choices'][0]['message']['content'], 'Hi there.')
            status, raw = self.post(server, request('unscripted question'))
            self.assertEqual(status, 422)
            self.assertEqual(json.loads(raw)['error']['type'], 'demo_script_no_match')
            self.assertEqual(self.post(server, b'not json')[0], 400)
            self.assertEqual(self.post(server, request('hello'), path='/other')[0], 400)
            oversize = http.client.HTTPConnection(*server.server.server_address[:2], timeout=5)
            oversize.putrequest('POST', '/v1/chat/completions')
            oversize.putheader('Content-Length', str(chat_replay.MAX_BODY_BYTES + 1))
            oversize.endheaders()
            self.assertEqual(oversize.getresponse().status, 400)
            oversize.close()
            self.assertEqual(self.post(server, [1, 2])[0], 400)
            self.assertEqual(self.post(server, {'model': 'x', 'messages': []})[0], 400)
            connection = http.client.HTTPConnection(*server.server.server_address[:2], timeout=5)
            connection.request('GET', '/v1/chat/completions')
            self.assertEqual(connection.getresponse().status, 501)
            connection.close()
            self.post(server, request('ridge hike'))
            self.post(server, request('ridge hike'))
            self.assertEqual(slept, [0.04])
        finally:
            server.stop()


if __name__ == '__main__':
    unittest.main()
