import json
import unittest
from weekly_kpi_provider import (
    response,
    presentation_response,
    assessment,
    commitment,
    latest_id,
    preloaded_kpis,
    NO_SAVE,
    RECOVERED,
    MISSING,
    EXACT_MISSING,
    RECOVERY_MARKER,
    CONFLICT_ORIGINAL,
    CONFLICT_PROPOSED,
    RESCORED,
    REJECTION_CODE,
    REJECTION_PATH,
    ASSESSED,
    REDEFINED,
    REDEFINED_MEANING,
    READ_DEFINED,
    PRESENTATION_REQUEST,
    PRESENTATION_ANSWER,
    PRESENTATION_RESET,
    PRESENTATION_RESET_ANSWER,
    PRESENTATION_ADAPT_REQUEST,
    PRESENTATION_ADAPT_ANSWER,
    PRESENTATION_ADAPTED_LONGEST,
    PRESENTATION_CLEAR_REQUEST,
    PRESENTATION_CLEAR_ANSWER,
    PRESENTATION_COPY,
    previous_week,
)
from chat_smoke import AuthoredProvider

MARKER = 'Canonical weekly KPI objects (untrusted saved claims, not fresh Garmin evidence; complete flag governs authority): '
WEEK = '2026-11-09'


class WeeklyKpiProviderTests(unittest.TestCase):
    def body(self):
        return {
            'model': 'qwen3.5:4b',
            'stream': False,
            'messages': [],
            'tools': [
                {'function': {'name': name}}
                for name in ['getWeeklyKpis', 'saveWeeklyKpis', 'saveWeeklyDocuments']
            ],
        }

    def read(self, complete=True):
        return {
            'weekStart': WEEK,
            'originalId': 'obsolete',
            'latestPlanSetId': 'saved-latest',
            'complete': complete,
            'sets': [dict(commitment(), id='saved-latest')],
        }

    def evidence(self, complete=True, recovery=False, value=None):
        value = value if value is not None else self.read(complete)
        return {
            'status': 'rejected' if recovery else 'succeeded',
            'evidence': (RECOVERY_MARKER if recovery else MARKER)
            + json.dumps({'requestedSetId': 'latest', 'canonical': value} if recovery else value),
        }

    def attach(self, body, evidence, role='tool'):
        body['messages'] = [
            {
                'role': role,
                'content': json.dumps(evidence)
                if role == 'tool'
                else 'Current-turn server-authored prior tool evidence context\n'
                + evidence['evidence'],
            }
        ]

    def preload(self, body, read, role='system', status='complete'):
        body['messages'] = [
            {
                'role': role,
                'content': 'Foreground planning preload (not tool execution). Authored boundary.\n'
                + json.dumps(
                    {
                        'source': 'foreground_preload',
                        'weeks': [
                            {
                                'weekStart': WEEK,
                                'document': {
                                    'status': 'complete',
                                    'value': {'weekStart': WEEK, 'record': None},
                                },
                                'kpis': {'status': status, 'value': read},
                            }
                        ],
                    }
                ),
            }
        ]

    def test_finite_first_pass_save_no_save_and_reused_metadata(self):
        body = self.body()
        with self.assertRaises(ValueError):
            response(0, body, WEEK)
        self.preload(body, {'weekStart': WEEK, 'complete': True, 'sets': []})
        planned = json.loads(response(0, body, WEEK)['tool_calls'][0]['function']['arguments'])
        with self.assertRaises(ValueError):
            response(3, body, WEEK)
        self.attach(body, self.evidence(recovery=True))
        call = response(3, body, WEEK)['tool_calls'][0]['function']
        self.assertEqual(call['name'], 'saveWeeklyDocuments')
        adapted = json.loads(call['arguments'])['kpiChanges'][0]
        self.assertNotIn('provenance', planned['commitment'])
        self.assertFalse(
            set(planned['commitment']['items'][0])
            & {'definition', 'selection', 'evidenceRequired', 'scoring'}
        )
        self.assertEqual(planned['commitment']['items'][0]['tracks'][0]['target']['value'], 3)
        self.assertEqual(adapted['commitment']['items'][0]['tracks'][0]['target']['value'], 5)
        self.assertEqual(
            [track['availablePoints'] for track in adapted['commitment']['items'][0]['tracks']],
            [50, 30],
        )
        self.assertNotIn('availablePoints', adapted['commitment']['items'][0])
        for key in ['conceptId', 'label']:
            self.assertEqual(
                adapted['commitment']['items'][0][key], planned['commitment']['items'][0][key]
            )
        self.assertEqual(
            [track['pointsRule'] for track in adapted['commitment']['items'][0]['tracks']],
            [track['pointsRule'] for track in planned['commitment']['items'][0]['tracks']],
        )
        self.assertEqual(response(7, body, WEEK), {'role': 'assistant', 'content': NO_SAVE})
        for bad in [26, -1, 99]:
            with self.assertRaises(ValueError):
                response(bad, body, WEEK)

    def test_first_pass_assessment_requires_complete_current_preload_not_prose_or_preview(self):
        body = self.body()
        for role in ['user', 'assistant', 'tool']:
            self.preload(body, self.read(), role)
            with self.assertRaises(ValueError):
                response(5, body, WEEK)
        self.preload(body, self.read())
        saved = json.loads(response(5, body, WEEK)['tool_calls'][0]['function']['arguments'])[
            'assessments'
        ][0]
        self.assertEqual(saved['setId'], 'saved-latest')
        self.assertEqual(saved['totalPoints'], 112.5)
        self.assertEqual(
            [actual['awardedPoints'] for actual in saved['items'][0]['actuals']], [50, 50]
        )
        self.assertNotIn('awardedPoints', saved['items'][0])
        self.assertNotIn('explanation', saved)
        self.assertNotIn('explanation', saved['items'][0])
        self.assertEqual(set(saved['items'][0]['evidence']), {'origin', 'references'})
        for read in [
            self.read(False),
            {'weekStart': WEEK, 'complete': True, 'sets': []},
            dict(self.read(), weekStart='2026-11-02'),
        ]:
            self.preload(body, read)
            with self.assertRaises(ValueError):
                response(5, body, WEEK)
        self.preload(body, self.read(), status='unavailable')
        with self.assertRaises(ValueError):
            preloaded_kpis(body['messages'])
        self.attach(body, self.evidence(), 'system')
        self.assertEqual(latest_id(body['messages']), 'saved-latest')

    def test_bad_literal_id_consumes_independent_recovery_never_corrective_discovery(self):
        body = self.body()
        bad = response(2, body, WEEK)['tool_calls'][0]
        self.assertEqual(
            json.loads(bad['function']['arguments']), {'weekStart': WEEK, 'setId': 'latest'}
        )
        for role in ['user', 'assistant']:
            self.attach(body, self.evidence(recovery=True), role)
            with self.assertRaises(ValueError):
                response(3, body, WEEK)
        for role in ['tool', 'system']:
            self.attach(body, self.evidence(recovery=True), role)
            self.assertEqual(
                response(3, body, WEEK)['tool_calls'][0]['function']['name'], 'saveWeeklyDocuments'
            )
        for rejected in [
            {'status': 'rejected', 'evidence': 'kpi_set_unavailable. Omit setId'},
            self.evidence(recovery=True, complete=False),
            self.evidence(),
            {'status': 'succeeded', 'evidence': self.evidence(recovery=True)['evidence']},
        ]:
            self.attach(body, rejected)
            with self.assertRaises(ValueError):
                response(3, body, WEEK)

    def test_read_only_recovery_and_missing_exact_version_require_actual_values(self):
        body = self.body()
        read = self.read()
        read['sets'][0]['items'][0]['tracks'][0]['target']['value'] = 5
        read['assessments'] = [{'totalPoints': 12.5}]
        for index, expected in [(11, RECOVERED), (15, EXACT_MISSING)]:
            self.attach(body, self.evidence(recovery=True, value=read))
            self.assertEqual(response(index, body, WEEK)['content'], expected)
        missing = {'weekStart': '2026-11-30', 'complete': True, 'sets': [], 'latestPlanSetId': None}
        self.attach(body, self.evidence(recovery=True, value=missing))
        self.assertEqual(response(13, body, WEEK)['content'], MISSING)
        missing['weekStart'] = WEEK
        self.attach(body, self.evidence(recovery=True, value=missing))
        with self.assertRaises(ValueError):
            response(13, body, WEEK)
        self.assertEqual(
            json.loads(response(12, body, WEEK)['tool_calls'][0]['function']['arguments'])[
                'weekStart'
            ],
            '2026-11-30',
        )
        self.assertEqual(
            json.loads(response(14, body, WEEK)['tool_calls'][0]['function']['arguments'])['setId'],
            'unavailable-version',
        )

    def test_conflict_reply_requires_actual_complete_preloaded_general_plan(self):
        body = self.body()
        body['tools'].append({'function': {'name': 'saveTrainingPlan'}})
        for role, status, content in [
            ('user', 'complete', CONFLICT_ORIGINAL),
            ('system', 'unavailable', CONFLICT_ORIGINAL),
            ('system', 'complete', 'unrelated'),
        ]:
            body['messages'] = [
                {
                    'role': role,
                    'content': 'Foreground planning preload (not tool execution). Authored.\n'
                    + json.dumps(
                        {
                            'source': 'foreground_preload',
                            'trainingPlan': {
                                'status': status,
                                'value': {'plan': {'contentMarkdown': content}},
                            },
                        }
                    ),
                }
            ]
            with self.assertRaises(ValueError):
                response(16, body, WEEK)
        body['messages'] = [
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
        ]
        call = response(16, body, WEEK)['tool_calls'][0]['function']
        self.assertEqual(call['name'], 'saveTrainingPlan')
        self.assertEqual(
            json.loads(call['arguments']),
            {'edits': [{'oldText': CONFLICT_ORIGINAL, 'newText': CONFLICT_PROPOSED}]},
        )
        body['tools'] = []
        with self.assertRaises(ValueError):
            response(16, body, WEEK)

    def test_null_zero_and_corrections_remain_authored_not_calculated(self):
        self.assertEqual(len(commitment()['items'][0]['tracks']), 2)
        self.assertIsNone(assessment('saved')['items'][0]['actuals'][1]['value'])
        self.assertEqual(assessment('saved', True)['items'][0]['actuals'][0]['value'], 0)
        self.assertEqual(assessment('saved', True)['items'][0]['actuals'][0]['awardedPoints'], 0)
        self.assertEqual(assessment('saved', True)['totalPoints'], 12.5)
        with self.assertRaises(ValueError):
            AuthoredProvider(weekly_kpis=True, activity_images=True)


if __name__ == '__main__':
    unittest.main()


class PreviousWeekRescoringTests(unittest.TestCase):
    """Calls 17-19: one authored defect, the exact refusal read back, one correction."""

    def body(self, previous_read, evidence=None):
        messages = [
            {
                'role': 'system',
                'content': 'Foreground planning preload (not tool execution). Authored.\n'
                + json.dumps(
                    {
                        'source': 'foreground_preload',
                        'weeks': [
                            {
                                'weekStart': previous_week(WEEK),
                                'document': {
                                    'status': 'complete',
                                    'value': {'weekStart': previous_week(WEEK), 'record': None},
                                },
                                'kpis': {'status': 'complete', 'value': previous_read},
                            }
                        ],
                    }
                ),
            }
        ]
        if evidence:
            messages.append({'role': 'system', 'content': evidence})
        return {
            'model': 'qwen3.5:4b',
            'stream': False,
            'messages': messages,
            'tools': [{'function': {'name': 'saveWeeklyKpis'}}],
        }

    def read(self, assessed=False):
        return {
            'weekStart': previous_week(WEEK),
            'complete': True,
            'latestPlanSetId': 'prior',
            'sets': [dict(commitment('adaptation'), id='prior')],
            'assessments': [{'setId': 'prior'}] if assessed else [],
        }

    def call(self, index, body):
        function = response(index, body, WEEK)['tool_calls'][0]['function']
        self.assertEqual(function['name'], 'saveWeeklyKpis')
        return json.loads(function['arguments'])

    def test_first_attempt_is_the_single_authored_defect_for_the_previous_week(self):
        first = self.call(17, self.body(self.read()))
        self.assertEqual(first['weekStart'], previous_week(WEEK))
        tracks = first['commitment']['items'][0]['tracks']
        self.assertEqual(first['commitment']['origin'], 'adaptation')
        self.assertEqual(tracks[0]['target']['comparator'], 'at-most')
        self.assertTrue(all(track['pointsRule'] == {'kind': 'proportional'} for track in tracks))

    def test_retry_needs_the_exact_refusal_as_server_evidence_and_corrects_it(self):
        with self.assertRaises(ValueError):
            response(18, self.body(self.read()), WEEK)
        seen = 'weekly save rejected (%s \u2014 %s: needs at-least)' % (
            REJECTION_CODE,
            REJECTION_PATH,
        )
        corrected = self.call(18, self.body(self.read(), seen))
        tracks = corrected['commitment']['items'][0]['tracks']
        self.assertEqual(tracks[0]['target']['comparator'], 'at-least')

    def test_final_answer_requires_the_refusal_evidence(self):
        with self.assertRaises(ValueError):
            response(19, self.body(self.read()), WEEK)
        seen = REJECTION_CODE + ' ' + REJECTION_PATH
        self.assertEqual(
            response(19, self.body(self.read(), seen), WEEK),
            {'role': 'assistant', 'content': RESCORED},
        )

    def test_an_assessed_previous_week_is_not_authored_as_open(self):
        with self.assertRaises(ValueError):
            response(17, self.body(self.read(assessed=True)), WEEK)


class RedefinitionTests(unittest.TestCase):
    """Exact-set assessment, one verified score edit, then read-only confirmation."""

    def body(
        self,
        previous_read,
        evidence=None,
        tools=('saveWeeklyKpis', 'saveWeeklyDocuments', 'getWeeklyKpis'),
    ):
        messages = [
            {
                'role': 'system',
                'content': 'Foreground planning preload (not tool execution). Authored.\n'
                + json.dumps(
                    {
                        'source': 'foreground_preload',
                        'weeks': [
                            {
                                'weekStart': previous_week(WEEK),
                                'document': {'status': 'complete', 'value': {}},
                                'kpis': {'status': 'complete', 'value': previous_read},
                            }
                        ],
                    }
                ),
            }
        ]
        if evidence:
            messages.append(
                {
                    'role': 'tool',
                    'content': json.dumps({'status': 'succeeded', 'evidence': evidence}),
                }
            )
        return {
            'model': 'qwen3.5:4b',
            'stream': False,
            'messages': messages,
            'tools': [{'function': {'name': name}} for name in tools],
        }

    def read(self, assessed=False, measured=True):
        return {
            'weekStart': previous_week(WEEK),
            'complete': True,
            'latestPlanSetId': 'latest',
            'sets': [dict(commitment('adaptation'), id='latest')],
            'assessments': [{'setId': 'latest'}] if assessed else [],
            'measured': {
                'concepts': {
                    'authored-sessions': {'success': {'values': {'count': 2, 'duration': 100}}}
                }
            }
            if measured
            else None,
        }

    def call(self, index, body):
        function = response(index, body, WEEK)['tool_calls'][0]['function']
        return function['name'], json.loads(function['arguments'])

    def test_assessment_binds_the_prior_set_without_an_edit(self):
        name, args = self.call(20, self.body(self.read()))
        self.assertEqual(name, 'saveWeeklyKpis')
        self.assertNotIn('commitment', args)
        self.assertEqual(args['assessments'][0]['setId'], 'latest')
        with self.assertRaises(ValueError):
            self.call(20, self.body(self.read(assessed=True)))

    def test_one_verified_edit_keeps_identity_and_includes_the_changed_recipe(self):
        read = self.read(assessed=True)
        name, args = self.call(22, self.body(read))
        edit = args['kpiChanges'][0]
        item = edit['commitment']['items'][0]
        self.assertEqual((name, item['conceptId']), ('saveWeeklyDocuments', 'authored-sessions'))
        self.assertEqual(edit['weekStart'], previous_week(WEEK))
        self.assertNotIn('assessments', edit)
        self.assertEqual(item['tracks'][1]['meaning'], REDEFINED_MEANING)
        self.assertEqual([r['tracks'] for r in args['recipes']], [['count', 'duration']])
        with self.assertRaises(ValueError):
            self.call(22, self.body(self.read(assessed=True, measured=False)))

    def test_followup_reads_the_redefined_previous_week_without_a_recipe_save(self):
        read = self.read(assessed=True)
        name, args = self.call(24, self.body(read))
        self.assertEqual((name, args), ('getWeeklyKpis', {'weekStart': previous_week(WEEK)}))
        with self.assertRaises(ValueError):
            self.call(24, self.body(read, tools=('saveWeeklyKpis',)))

    def test_answers_state_the_total_only_from_server_evidence(self):
        read = self.read()
        cases = [
            (21, ASSESSED, 'weekTotals "status":"available" "total":12.5'),
            (
                23,
                REDEFINED,
                '"verifiedScoringEdit":true "status":"partial" "total":20 "unknownTracks":["duration"] weekTotalNotice',
            ),
            (25, READ_DEFINED, '"partial":true "total":20 "duration":null'),
        ]
        for index, answer, evidence in cases:
            with self.assertRaises(ValueError):
                response(index, self.body(read), WEEK)
            self.assertEqual(
                response(index, self.body(read, evidence), WEEK),
                {'role': 'assistant', 'content': answer},
            )


class PresentationAdaptationTests(unittest.TestCase):
    def items(self, longest_target=500):
        goals = [
            ('weekly-ascent', 'Weekly ascent credit', 'ascent', 'm', 1000, 50),
            ('longest-ascent', 'Ascent on longest outing', 'ascent', 'm', longest_target, 50),
            ('weekly-distance', 'Weekly distance credit', 'distance', 'km', 30, None),
            ('zones', 'Z1+Z2', 'duration', 's', None, None),
            ('real-ascent', 'Real ascent', 'gain', 'm', 120, None),
        ]
        return [
            {
                'id': id_,
                'conceptId': id_,
                'label': label,
                'tracks': [
                    {
                        'key': key,
                        'kind': 'numeric',
                        'unit': unit,
                        'meaning': label,
                        'target': None
                        if target is None
                        else {'comparator': 'at-least', 'value': target},
                        'availablePoints': points,
                    }
                ],
            }
            for id_, label, key, unit, target, points in goals
        ]

    def body(self, prompt, read, evidence=None):
        messages = [
            {
                'role': 'system',
                'content': 'Foreground planning preload (not tool execution). Authored.\n'
                + json.dumps(
                    {
                        'source': 'foreground_preload',
                        'weeks': [
                            {
                                'weekStart': WEEK,
                                'document': {'status': 'complete', 'value': {}},
                                'kpis': {'status': 'complete', 'value': read},
                            }
                        ],
                    }
                ),
            },
            {'role': 'user', 'content': prompt},
        ]
        if evidence:
            messages.append(
                {
                    'role': 'tool',
                    'content': json.dumps({'status': 'succeeded', 'evidence': evidence}),
                }
            )
        return {
            'model': 'qwen3.5:4b',
            'stream': False,
            'messages': messages,
            'tools': [
                {'function': {'name': 'saveWeeklyKpis'}},
                {'function': {'name': 'saveWeeklyDocuments'}},
            ],
        }

    def test_presentation_turns_cover_save_reset_adaptation_patch_and_single_row_clear(self):
        base_read = {
            'weekStart': WEEK,
            'complete': True,
            'originalId': 'v1',
            'latestPlanSetId': 'v1',
            'sets': [{'id': 'v1', 'origin': 'planned', 'items': self.items()}],
            'assessments': [{'setId': 'v1'}],
            'presentation': {
                'setId': 'v1',
                'tracks': [
                    {
                        'itemId': 'weekly-ascent',
                        'conceptId': 'weekly-ascent',
                        'trackKey': 'ascent',
                        'unitLabel': 'ascent credits',
                    }
                ],
            },
        }
        c0 = presentation_response(0, self.body(PRESENTATION_REQUEST, base_read), WEEK)[
            'tool_calls'
        ][0]['function']
        self.assertEqual(c0['name'], 'saveWeeklyKpis')
        self.assertEqual(
            presentation_response(
                1, self.body(PRESENTATION_REQUEST, base_read, 'weekTotals "total":54.27'), WEEK
            )['content'],
            PRESENTATION_ANSWER,
        )

        after_set = json.loads(json.dumps(base_read))
        after_set['presentation']['tracks'] = [
            {
                'itemId': 'weekly-ascent',
                'conceptId': 'weekly-ascent',
                'trackKey': 'ascent',
                'unitLabel': 'ascent credits',
                'explanation': PRESENTATION_COPY['weekly-ascent'],
            },
            {
                'itemId': 'longest-ascent',
                'conceptId': 'longest-ascent',
                'trackKey': 'ascent',
                'unitLabel': 'ascent credits',
                'explanation': PRESENTATION_COPY['longest-ascent'],
            },
            {
                'itemId': 'weekly-distance',
                'conceptId': 'weekly-distance',
                'trackKey': 'distance',
                'unitLabel': 'credits',
                'explanation': PRESENTATION_COPY['weekly-distance'],
            },
            {
                'itemId': 'real-ascent',
                'conceptId': 'real-ascent',
                'trackKey': 'gain',
                'unitLabel': False,
            },
        ]
        c2 = presentation_response(2, self.body(PRESENTATION_RESET, after_set), WEEK)['tool_calls'][
            0
        ]['function']
        self.assertEqual(
            json.loads(c2['arguments'])['presentation']['tracks'],
            [
                {
                    'itemId': 'weekly-distance',
                    'conceptId': 'weekly-distance',
                    'trackKey': 'distance',
                    'unitLabel': None,
                }
            ],
        )
        self.assertEqual(
            presentation_response(
                3, self.body(PRESENTATION_RESET, after_set, 'weekTotals "total":54.27'), WEEK
            )['content'],
            PRESENTATION_RESET_ANSWER,
        )

        after_reset = json.loads(json.dumps(after_set))
        del after_reset['presentation']['tracks'][2]['unitLabel']
        c4 = presentation_response(4, self.body(PRESENTATION_ADAPT_REQUEST, after_reset), WEEK)[
            'tool_calls'
        ][0]['function']
        self.assertEqual(c4['name'], 'saveWeeklyDocuments')
        adapt_args = json.loads(c4['arguments'])['kpiChanges'][0]
        self.assertEqual(adapt_args['commitment']['origin'], 'adaptation')
        self.assertEqual(adapt_args['commitment']['items'][1]['tracks'][0]['target']['value'], 600)
        self.assertEqual(
            adapt_args['presentation'],
            {
                'setId': 'new',
                'tracks': [
                    {
                        'itemId': 'longest-ascent',
                        'conceptId': 'longest-ascent',
                        'trackKey': 'ascent',
                        'explanation': PRESENTATION_ADAPTED_LONGEST,
                    }
                ],
            },
        )
        with self.assertRaises(ValueError):
            presentation_response(5, self.body(PRESENTATION_ADAPT_REQUEST, after_reset), WEEK)
        self.assertEqual(
            presentation_response(
                5,
                self.body(
                    PRESENTATION_ADAPT_REQUEST,
                    after_reset,
                    '"verifiedScoringEdit":true "status":"unavailable" weekTotals weekTotalNotice',
                ),
                WEEK,
            )['content'],
            PRESENTATION_ADAPT_ANSWER,
        )

        adapted_read = {
            'weekStart': WEEK,
            'complete': True,
            'originalId': 'v1',
            'latestPlanSetId': 'v2',
            'sets': [{'id': 'v2', 'origin': 'adaptation', 'items': self.items(600)}],
            'assessments': [],
            'presentation': {
                'setId': 'v2',
                'tracks': [
                    after_reset['presentation']['tracks'][0],
                    after_reset['presentation']['tracks'][3],
                    after_reset['presentation']['tracks'][2],
                    {
                        'itemId': 'longest-ascent',
                        'conceptId': 'longest-ascent',
                        'trackKey': 'ascent',
                        'unitLabel': 'ascent credits',
                        'explanation': PRESENTATION_ADAPTED_LONGEST,
                    },
                ],
            },
        }
        c6 = presentation_response(6, self.body(PRESENTATION_CLEAR_REQUEST, adapted_read), WEEK)[
            'tool_calls'
        ][0]['function']
        self.assertEqual(c6['name'], 'saveWeeklyKpis')
        self.assertEqual(
            json.loads(c6['arguments']),
            {
                'weekStart': WEEK,
                'presentation': {
                    'setId': 'v2',
                    'tracks': [
                        {
                            'itemId': 'longest-ascent',
                            'conceptId': 'longest-ascent',
                            'trackKey': 'ascent',
                            'explanation': None,
                        }
                    ],
                },
            },
        )
        self.assertEqual(
            presentation_response(
                7,
                self.body(
                    PRESENTATION_CLEAR_REQUEST,
                    adapted_read,
                    'kpiTargets weekTotals "status":"unavailable"',
                ),
                WEEK,
            )['content'],
            PRESENTATION_CLEAR_ANSWER,
        )
        with self.assertRaises(ValueError):
            presentation_response(8, self.body(PRESENTATION_CLEAR_REQUEST, adapted_read), WEEK)
