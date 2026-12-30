"""Before-use finite authored chat provider/seed/serialization contracts, no native launch."""

import base64
import contextlib
import http.client
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import chat_smoke
from chat_smoke import ANSWER, FOLLOWUP, MODEL, AuthoredProvider, response, seed_run


class ChatSmokeTests(unittest.TestCase):
    def body(self, evidence=''):
        return {
            'model': MODEL,
            'messages': [{'role': 'user', 'content': evidence}],
            'tools': [
                {'function': {'name': name}}
                for name in [
                    'verifyActivityReference',
                    'analyzeActivityTerrain',
                    'getActivityDashboard',
                ]
            ],
        }

    def test_memory_catalog_upgrade_preserves_selected_chat_identity_and_keyless_scope(self):
        base = {
            'keys': {},
            'fields': {
                'DATABASE_PATH': '/authored/run.sqlite',
                'OLLAMA_BASE_URL': 'http://127.0.0.1:12345/v1',
            },
        }
        value = chat_smoke.memory_settings(base)
        self.assertEqual(
            value['chatCatalog']['entries'][0],
            {'id': 'entry_legacy_ollama', 'provider': 'ollama', 'modelId': MODEL},
        )
        self.assertEqual(value['fields']['DATABASE_PATH'], base['fields']['DATABASE_PATH'])
        self.assertEqual(value['fields']['OLLAMA_BASE_URL'], base['fields']['OLLAMA_BASE_URL'])
        self.assertEqual(
            json.loads(value['fields']['SUMMARY_MODEL'])['entryId'], 'entry_authored_memory'
        )
        self.assertEqual(value['keys'], {})
        self.assertNotIn('SUMMARY_ENABLED', base['fields'])
        with self.assertRaises(ValueError):
            chat_smoke.memory_settings({**base, 'keys': {'openai': 'forbidden'}})

    def test_memory_single_pass_full_prior_profile_and_no_private_input(self):
        payload = {
            'previous': chat_smoke.MEMORY_PRIOR,
            'newSources': [{'user': 'Actually mornings now work better.'}],
            'currentProfile': {},
            'targetCharacters': 6000,
        }
        body = {
            'model': chat_smoke.MEMORY_MODEL,
            'messages': [
                {
                    'role': 'system',
                    'content': 'Normal maintenance automatically learns, corrects and consolidates',
                },
                {'role': 'user', 'content': json.dumps(payload)},
            ],
        }
        result, summary = chat_smoke.memory_response(body)
        self.assertTrue(summary)
        self.assertEqual(
            json.loads(result['content']), {'summary': chat_smoke.MEMORY_CURATED, 'exclude': []}
        )
        for changed in [
            dict(payload, previous=''),
            dict(payload, newSources=[]),
            dict(payload, targetCharacters=1),
            dict(payload, previous=chat_smoke.MEMORY_PRIOR + 'Separate authored preference'),
        ]:
            with self.assertRaises(ValueError):
                chat_smoke.memory_response(
                    {
                        **body,
                        'messages': [
                            body['messages'][0],
                            {'role': 'user', 'content': json.dumps(changed)},
                        ],
                    }
                )
        for changed in [
            dict(body, model='private'),
            dict(body, stream=True),
            dict(body, tools=[{}]),
        ]:
            with self.assertRaises(ValueError):
                chat_smoke.memory_response(changed)
        title, summary = chat_smoke.memory_response(
            {
                **body,
                'messages': [
                    {'role': 'user', 'content': json.dumps({'firstPrompt': 'Authored request'})}
                ],
            }
        )
        self.assertFalse(summary)
        self.assertEqual(json.loads(title['content']), {'title': 'Authored continuity'})

    def test_routine_privacy_is_decided_in_the_same_request_not_prefiltered(self):
        payload = {
            'previous': chat_smoke.MEMORY_CURATED,
            'newSources': [{'user': chat_smoke.ROUTINE_PRIVACY_TEXT}],
            'currentProfile': {},
            'targetCharacters': 6000,
        }
        response, maintenance = chat_smoke.memory_response(
            {
                'model': chat_smoke.MEMORY_MODEL,
                'messages': [
                    {
                        'role': 'system',
                        'content': 'automatically learns, corrects and consolidates',
                    },
                    {'role': 'user', 'content': json.dumps(payload)},
                ],
            }
        )
        self.assertTrue(maintenance)
        self.assertEqual(
            json.loads(response['content']), {'summary': chat_smoke.MEMORY_CURATED, 'exclude': [0]}
        )

    def test_memory_plan_actions_are_finite_and_require_actual_schemas(self):
        body = self.body()
        body['tools'] = [
            {'function': {'name': name}}
            for name in [
                'getTrainingPlan',
                'getWeeklyPlan',
                'saveTrainingPlan',
                'saveWeeklyDocuments',
            ]
        ]
        for index, name in enumerate(
            ['getTrainingPlan', 'getWeeklyPlan', 'saveTrainingPlan', 'saveWeeklyDocuments'], 9
        ):
            self.assertEqual(
                chat_smoke.memory_chat_response(index, body, '2026-11-09')['tool_calls'][0][
                    'function'
                ]['name'],
                name,
            )
        self.assertGreater(len(chat_smoke.LONG_CONTINUITY), 4000)
        self.assertLess(len(chat_smoke.LONG_CONTINUITY), 6000)
        self.assertEqual(
            chat_smoke.memory_chat_response(13, body, '2026-11-09')['content'],
            chat_smoke.LONG_CONTINUITY,
        )
        with self.assertRaisesRegex(ValueError, 'Complete long'):
            chat_smoke.memory_chat_response(14, body, '2026-11-09')
        continued = {
            **body,
            'messages': [
                {
                    'role': 'system',
                    'content': chat_smoke.LONG_CONTINUITY
                    + ' unverified continuity, not evidence or permission '
                    + chat_smoke.MEMORY_CURATED,
                }
            ],
        }
        self.assertEqual(
            chat_smoke.memory_chat_response(14, continued, '2026-11-09')['content'], FOLLOWUP
        )
        private_turn = {
            **body,
            'messages': [{'role': 'user', 'content': chat_smoke.ROUTINE_PRIVACY_TEXT}],
        }
        self.assertEqual(
            chat_smoke.memory_chat_response(15, private_turn, '2026-11-09')['content'], FOLLOWUP
        )
        with self.assertRaises(ValueError):
            chat_smoke.memory_chat_response(15, body, '2026-11-09')
        for index, changed in [
            (16, body),
            (9, dict(body, tools=[])),
            (9, dict(body, model='private')),
        ]:
            with self.assertRaises(ValueError):
                chat_smoke.memory_chat_response(index, changed, '2026-11-09')

    def test_independent_reads_share_one_planner_response_without_losing_identities(self):
        body = {**self.body(), 'parallel_tool_calls': True}
        for index in [1, 4]:
            calls = response(index, body, batch_reads=True)['tool_calls']
            self.assertEqual(
                [call['function']['name'] for call in calls],
                ['analyzeActivityTerrain', 'getActivityDashboard'],
            )
            self.assertEqual(len({call['id'] for call in calls}), 2)
        self.assertEqual(
            response(2, {**self.valid_body(), 'parallel_tool_calls': True}, batch_reads=True)[
                'content'
            ],
            ANSWER,
        )
        self.assertEqual(response(6, body, batch_reads=True)['content'], FOLLOWUP)
        for index, bad in [(7, body), (1, self.body()), (2, body)]:
            with self.assertRaises(ValueError):
                response(index, bad, batch_reads=True)
        with self.assertRaises(ValueError):
            response(1, body, activity_images=True, batch_reads=True)

    def test_fixed_order_plain_text_and_extra_call_refusal(self):
        for index in [0, 4]:
            call = response(index, self.body())['tool_calls'][0]['function']
            self.assertEqual(call['name'], 'verifyActivityReference')
            self.assertEqual(json.loads(call['arguments']), {'garminId': 'weekdayHike'})
        for index in [1, 5]:
            self.assertEqual(
                response(index, self.body())['tool_calls'][0]['function']['name'],
                'analyzeActivityTerrain',
            )
        for index in [2, 6]:
            self.assertEqual(
                response(index, self.body())['tool_calls'][0]['function']['name'],
                'getActivityDashboard',
            )
        for index in [3, 7]:
            self.assertEqual(
                response(index, self.valid_body()), {'role': 'assistant', 'content': ANSWER}
            )
        self.assertEqual(response(8, self.body()), {'role': 'assistant', 'content': FOLLOWUP})
        for index, body in [
            (9, self.body()),
            (3, self.body()),
            (0, {**self.body(), 'model': 'private'}),
            (0, {**self.body(), 'stream': True}),
            (0, {**self.body(), 'tools': [{'function': {'name': 'completeTrainerTurn'}}]}),
        ]:
            with self.assertRaises(ValueError):
                response(index, body)

    def valid_body(self):
        body = self.body(
            '6543 4321 321 123 weekdayHike analyzeActivityTerrain succeeded getActivityDashboard succeeded available'
        )
        dashboard = {
            'heartRateZones': {
                'status': 'available',
                'timeSource': 'garmin_activity',
                'sourceTotalSeconds': 999,
                'activityDurationSec': 4321,
                'classifiedSeconds': 900,
                'buckets': [{'seconds': n} for n in [0, 90, 180, 270, 360]],
            },
            'terrain': {'status': 'available', 'sections': [{'meanGradePct': 10}]},
        }
        body['messages'].append(
            {
                'role': 'tool',
                'content': json.dumps(
                    {'evidence': 'Dashboard values and explicit limits: ' + json.dumps(dashboard)}
                ),
            }
        )
        return body

    def test_legacy_text_and_native_single_carrier_both_preserve_values(self):
        body = self.valid_body()
        evidence = json.loads(body['messages'].pop()['content'])['evidence']
        body['messages'].append(
            {
                'role': 'system',
                'content': evidence + '\nTrailing ordinary policy remains independent.',
            }
        )
        self.assertEqual(response(3, body)['content'], ANSWER)
        body['messages'].append({'role': 'tool', 'content': json.dumps({'evidence': evidence})})
        with self.assertRaisesRegex(ValueError, 'Exactly one'):
            response(3, body)

    def test_tuning_requires_effective_values_from_both_actual_tool_carriers(self):
        expected = chat_smoke.CHANGED_TERRAIN_TUNING
        for stale in (None, 'tool', 'dashboard'):
            body = self.valid_body()
            output = json.loads(body['messages'][-1]['content'])
            marker = 'Dashboard values and explicit limits: '
            dashboard = json.loads(output['evidence'].split(marker)[1])
            dashboard['terrain'].update(
                method='terrain-v3',
                parameters=chat_smoke.DEFAULT_TERRAIN_TUNING if stale == 'dashboard' else expected,
            )
            body['messages'][-1]['content'] = json.dumps(
                {'evidence': marker + json.dumps(dashboard)}
            )
            body['messages'].append(
                {
                    'role': 'tool',
                    'content': json.dumps(
                        {
                            'evidence': 'Method/whole-analysis coverage: '
                            + json.dumps(
                                {
                                    'method': 'terrain-v3',
                                    'parameters': chat_smoke.DEFAULT_TERRAIN_TUNING
                                    if stale == 'tool'
                                    else expected,
                                }
                            )
                        }
                    ),
                }
            )
            if stale:
                with self.assertRaisesRegex(ValueError, 'effective tuning'):
                    response(3, body, expected_tuning=expected)
            else:
                self.assertEqual(response(3, body, expected_tuning=expected)['content'], ANSWER)

    def test_requires_actual_zone_values_complete_parity_and_no_route(self):
        body = self.valid_body()
        self.assertEqual(response(3, body)['content'], ANSWER)
        with self.assertRaisesRegex(ValueError, 'parity mismatch'):
            response(3, body, {'status': 'available'})
        for change in ['missing-zone', 'bad-value', 'route']:
            body = self.valid_body()
            output = json.loads(body['messages'][-1]['content'])
            dashboard = json.loads(
                output['evidence'].split('Dashboard values and explicit limits: ')[1]
            )
            if change == 'missing-zone':
                dashboard['heartRateZones']['buckets'].pop()
            elif change == 'bad-value':
                dashboard['heartRateZones']['sourceTotalSeconds'] = 4321
            else:
                dashboard['route'] = {}
            output['evidence'] = 'Dashboard values and explicit limits: ' + json.dumps(dashboard)
            body['messages'][-1]['content'] = json.dumps(output)
            with self.assertRaises(ValueError):
                response(3, body)

    def test_finite_selected_image_wire_and_no_later_replay(self):
        body = self.valid_body()
        body['model'] = chat_smoke.VISION_MODEL
        call = response(2, self.body() | {'model': chat_smoke.VISION_MODEL}, activity_images=True)[
            'tool_calls'
        ][0]['function']
        self.assertEqual(json.loads(call['arguments'])['panels'], chat_smoke.PANELS)
        raw = (
            b'\x89PNG\r\n\x1a\n'
            + bytes(8)
            + (960).to_bytes(4, 'big')
            + (540).to_bytes(4, 'big')
            + bytes(9)
        )
        parts = []
        for panel in chat_smoke.PANELS:
            parts += [
                {
                    'type': 'text',
                    'text': 'Current-turn '
                    + panel
                    + ' image for activity weekdayHike, call authored-2',
                },
                {
                    'type': 'image_url',
                    'image_url': {'url': 'data:image/png;base64,' + base64.b64encode(raw).decode()},
                },
            ]
        body['messages'].append({'role': 'user', 'content': parts})
        self.assertEqual(response(3, body, activity_images=True)['content'], ANSWER)
        for index in [0, 2, 8]:
            with self.assertRaisesRegex(ValueError, 'outside admitted'):
                response(index, body, activity_images=True)
        body['messages'][-1]['content'][0]['text'] = (
            'Current-turn route image for activity other, call authored-2'
        )
        with self.assertRaisesRegex(ValueError, 'binding'):
            response(3, body, activity_images=True)
        body['messages'].pop()
        with self.assertRaisesRegex(ValueError, 'four'):
            response(3, body, activity_images=True)

    def test_conflict_hook_uses_only_the_explicit_owned_run_and_fixed_manual_plan_route(self):
        from weekly_kpi_provider import CONFLICT_ORIGINAL, CONFLICT_EXTERNAL

        provider = AuthoredProvider(weekly_kpis=True)
        provider.calls = [{} for _ in range(16)]
        body = {
            **self.body(),
            'tools': [{'function': {'name': 'saveTrainingPlan'}}],
            'messages': [
                {
                    'role': 'system',
                    'content': 'Foreground planning preload (not tool execution). Authored.\n'
                    + json.dumps(
                        {
                            'source': 'foreground_preload',
                            'trainingPlan': {
                                'status': 'complete',
                                'value': {'plan': {'contentMarkdown': CONFLICT_ORIGINAL}},
                            },
                        }
                    ),
                }
            ],
        }
        client = http.client.HTTPConnection(
            '127.0.0.1', provider.server.server_address[1], timeout=2
        )
        try:
            with patch.object(chat_smoke, 'api') as mutate:
                client.request(
                    'POST',
                    '/v1/chat/completions',
                    json.dumps(body),
                    {'Content-Type': 'application/json'},
                )
                reply = client.getresponse()
                self.assertEqual(reply.status, 400)
                reply.read()
                mutate.assert_not_called()
                provider.conflict_run = object()
                client.request(
                    'POST',
                    '/v1/chat/completions',
                    json.dumps(body),
                    {'Content-Type': 'application/json'},
                )
                reply = client.getresponse()
                self.assertEqual(reply.status, 200)
                reply.read()
                mutate.assert_called_once_with(
                    provider.conflict_run,
                    'PUT',
                    '/api/training-plan',
                    {'contentMarkdown': CONFLICT_EXTERNAL},
                )
        finally:
            client.close()
            provider.stop()

    def test_actual_loopback_protocol_and_owned_shutdown(self):
        provider = AuthoredProvider()
        client = http.client.HTTPConnection(
            '127.0.0.1', provider.server.server_address[1], timeout=2
        )
        try:
            client.request('POST', '/private', '{}')
            reply = client.getresponse()
            self.assertEqual(reply.status, 400)
            reply.read()
            client.request(
                'POST',
                '/v1/chat/completions',
                json.dumps({**self.body(), 'parallel_tool_calls': True}),
                {'Content-Type': 'application/json'},
            )
            reply = client.getresponse()
            self.assertEqual(reply.status, 200)
            self.assertEqual(json.loads(reply.read())['choices'][0]['finish_reason'], 'tool_calls')
            self.assertEqual(
                provider.calls,
                [
                    {
                        'tool': 'verifyActivityReference',
                        'tools': ['verifyActivityReference'],
                        'ordinaryText': False,
                    }
                ],
            )
        finally:
            client.close()
            provider.stop()
        self.assertFalse(provider.thread.is_alive())

    def test_runner_binds_existing_preparation_signature_before_native_use(self):
        self.addCleanup(os.umask, os.umask(0o077))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            observed = []

            def preparation(repo, bundle, source, scratch):
                observed.append((repo, bundle, source, scratch))
                raise ValueError('stop before native')

            def prepare(scratch, args, scenario):
                self.assertEqual(
                    (args.input_file, args.grant_file, args.provenance_file, args.anchor),
                    (None, None, None, None),
                )
                self.assertEqual(scenario, 'ordinary')
                return object()

            with (
                patch('sys.argv', ['chat_smoke.py', '--scratch', str(root), '--bundle', str(root)]),
                patch.object(chat_smoke.resources, 'configure', side_effect=lambda path: path),
                patch.object(chat_smoke, 'prepare', side_effect=prepare),
                patch.object(chat_smoke, 'source_identity', return_value='authored-source'),
                patch.object(chat_smoke, 'ordinary_preparation', side_effect=preparation),
            ):
                with self.assertRaisesRegex(ValueError, 'stop before native'):
                    chat_smoke.main.__wrapped__()
            self.assertEqual(observed[0][1:], (root, 'authored-source', root))

    def test_seed_only_stopped_run_copy_and_preserve_keyless_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'config').mkdir()
            settings = root / 'config/settings-v2.json'
            settings.write_text(json.dumps({'version': 2, 'keys': {}, 'fields': {}}))
            database = root / 'trainer.sqlite'
            with contextlib.closing(sqlite3.connect(database)) as db:
                db.execute(
                    'create table activity(id,garmin_id,name,sport,started_at,local_date,duration_sec,distance_meters,elevation_gain_meters,avg_heart_rate)'
                )
                db.execute(
                    'create table activity_stream_point(garmin_id,elapsed_sec,timestamp,distance_meters,altitude_meters,heart_rate)'
                )
                db.execute(
                    'create table activity_hr_zone_time(garmin_id,zone,fetched_at,source,status,seconds,source_lower_bpm,source_total_seconds)'
                )
            run = SimpleNamespace(root=root, database=database, child=None)
            provider = SimpleNamespace(server=SimpleNamespace(server_address=('127.0.0.1', 12345)))
            seed_run(run, provider)
            self.assertTrue((root / 'prepared-keyless-settings.json').exists())
            self.assertEqual(
                json.loads(settings.read_text())['fields']['OLLAMA_BASE_URL'],
                'http://127.0.0.1:12345/v1',
            )
            with contextlib.closing(sqlite3.connect(database)) as db:
                self.assertEqual(
                    db.execute('select count(*) from activity_stream_point').fetchone()[0], 101
                )
                self.assertEqual(
                    db.execute('select duration_sec,distance_meters from activity').fetchone(),
                    (4321, 6543),
                )
                self.assertEqual(
                    db.execute(
                        'select seconds from activity_hr_zone_time order by zone'
                    ).fetchall(),
                    [(0,), (90,), (180,), (270,), (360,)],
                )
            run.child = object()
            with self.assertRaises(ValueError):
                seed_run(run, provider)

    def test_capture_failure_stage_maps_only_fixed_privacy_safe_labels(self):
        for stage in chat_smoke.ORDINARY_CHAT_CAPTURE_STAGES:
            self.assertEqual(
                chat_smoke.capture_failure_stage(
                    RuntimeError(chat_smoke.ORDINARY_CHAT_CAPTURE_REFUSAL_PREFIX + stage)
                ),
                stage,
            )
        self.assertEqual(
            chat_smoke.capture_failure_stage(
                RuntimeError('Bridge status 409: Rendered command refused or failed')
            ),
            'rendered-refused',
        )
        self.assertEqual(
            chat_smoke.capture_failure_stage(
                RuntimeError(
                    'Bridge status 504: Renderer deadline: effect unknown; inspect before further mutation'
                )
            ),
            'renderer-deadline',
        )
        self.assertEqual(
            chat_smoke.capture_failure_stage(
                RuntimeError('Bridge status 504: Closed renderer result schema refused')
            ),
            'unexpected-error',
        )
        self.assertEqual(
            chat_smoke.capture_failure_stage(
                RuntimeError('Bridge status 409: PNG bound private-dom-text')
            ),
            'bridge-409',
        )
        self.assertEqual(
            chat_smoke.capture_failure_stage(
                RuntimeError(chat_smoke.ORDINARY_CHAT_CAPTURE_REFUSAL_PREFIX + 'private-dom-text')
            ),
            'bridge-409',
        )
        self.assertEqual(
            chat_smoke.capture_failure_stage(ValueError('private dom snippet')),
            'unexpected-error',
        )

    def test_provider_error_capture_retries_only_canonical_answer(self):
        answer_pending = RuntimeError(
            chat_smoke.ORDINARY_CHAT_CAPTURE_REFUSAL_PREFIX + 'canonical-answer'
        )
        private_ancestor = RuntimeError(
            chat_smoke.ORDINARY_CHAT_CAPTURE_REFUSAL_PREFIX + 'private-ancestor'
        )
        run = Mock()
        run.command.side_effect = [answer_pending, private_ancestor]
        with (
            patch.object(chat_smoke.time, 'sleep') as sleep,
            self.assertRaisesRegex(RuntimeError, 'private-ancestor'),
        ):
            chat_smoke.capture_provider_error(run)
        sleep.assert_called_once_with(0.25)
        self.assertEqual(run.command.call_count, 2)

    def test_post_restart_capture_failure_records_viewport_and_safe_stage_in_receipt(self):
        self.addCleanup(os.umask, os.umask(0o077))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()

            class FakeRun:
                def __init__(self, *_args, **_kwargs):
                    self.id = 'run-failed-capture'
                    self.binary = 'fake-binary'
                    self.pids = []
                    self.boot = 0

                def start(self, _binary):
                    self.boot += 1

                def stop(self):
                    return None

                def wait(self, _predicate, _label):
                    return None

                def command(self, command):
                    if command['type'] == 'captureView' and command['preset'] == 'narrow':
                        raise RuntimeError(
                            'Bridge status 409: Ordinary chat capture failed at canonical-answer'
                        )
                    return {'ok': True}

            class FakeProvider:
                def __init__(self, **_kwargs):
                    self.calls = []
                    self.measurements = []
                    self.captures = []

                def stop(self):
                    return None

            class FakeObserver:
                def __init__(self, *_args, **_kwargs):
                    return None

                def stop(self, _pids):
                    return {'samples': 1, 'ownedNativeFrontmost': False, 'pointerPositions': 1}

            @contextlib.contextmanager
            def preparation(*_args):
                yield (object(), {})

            prepared = SimpleNamespace(
                database=root / 'authored.sqlite', verify_current=lambda: None
            )
            with (
                patch('sys.argv', ['chat_smoke.py', '--scratch', str(root), '--bundle', str(root)]),
                patch.object(chat_smoke.resources, 'configure', side_effect=lambda path: path),
                patch.object(chat_smoke, 'private_directory', side_effect=lambda path: path),
                patch.object(chat_smoke, 'prepare', return_value=prepared),
                patch.object(chat_smoke, 'source_identity', return_value='authored-source'),
                patch.object(chat_smoke, 'ordinary_preparation', side_effect=preparation),
                patch.object(chat_smoke, 'OrdinaryRun', FakeRun),
                patch.object(chat_smoke, 'AuthoredProvider', FakeProvider),
                patch.object(chat_smoke, 'Observer', FakeObserver),
                patch.object(chat_smoke, 'seed_run', return_value=None),
                patch.object(chat_smoke, 'exercise', return_value=['conv-1']),
            ):
                with self.assertRaisesRegex(
                    RuntimeError, 'Ordinary chat capture failed at canonical-answer'
                ):
                    chat_smoke.main.__wrapped__()
            receipts = list(root.glob('chat-receipt-*.json'))
            self.assertEqual(len(receipts), 1)
            receipt = json.loads(receipts[0].read_text())
            self.assertFalse(receipt['passed'])
            self.assertEqual(receipt['runId'], 'run-failed-capture')
            self.assertEqual(
                receipt['failure'],
                {
                    'stage': 'post-restart-capture',
                    'viewport': 'narrow',
                    'captureStage': 'canonical-answer',
                },
            )


if __name__ == '__main__':
    unittest.main()
