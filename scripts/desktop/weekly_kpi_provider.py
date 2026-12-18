"""Finite authored provider replies, never real-provider reasoning evidence."""

import datetime
import json
import re
from copy import deepcopy

ANSWER = 'Authored structured weekly operation completed; saved facts remain distinct from fresh Garmin evidence.'
NO_SAVE = 'Authored draft only; no structured changes saved.'
RECOVERED = 'Saved canonical targets are 5 sessions and 90 minutes; reviewed points are 12.5. The requested version is unavailable; no data changed.'
MISSING = (
    'No goals are saved for that week. The requested saved version is unavailable; no data changed.'
)
EXACT_MISSING = 'The requested saved version is unavailable. Canonical targets are separate evidence, not that version; no data changed.'
RECOVERY_MARKER = 'Independent canonical week recovery: '
CONFLICT_ORIGINAL = 'Authored conflict original.'
CONFLICT_EXTERNAL = 'Authored concurrent edit.'
CONFLICT_PROPOSED = 'Authored stale proposal.'
RESCORED = 'Authored previous-week rescoring saved after one corrected attempt; saved facts remain distinct from fresh Garmin evidence.'
REJECTION_PATH = 'commitment.items[0].tracks[0].target'
REJECTION_CODE = 'invalid_kpi_points_rule'
REDEFINED_MEANING = 'Selected session duration with recorded ascent evidence'
ASSESSED = 'Authored assessment saved on the prior set.'
REDEFINED = "Last week's edit saved. The two recorded sessions count, but duration credit is unknown without ascent evidence: 20 / 80 points so far."
READ_DEFINED = 'The saved score is still partial at 20 / 80; qualifying duration remains unknown. Nothing changed.'
RECIPE_SQL = "select count(*) as count, sum(case when elevation_gain_meters is not null then duration_sec end) / 60.0 as duration, count(*)-count(elevation_gain_meters) as missing_source from activity where sport in ('hiking','walking') and started_at >= :week_start_ms and started_at < :week_end_ms"


def commitment(origin='planned'):
    return {
        'origin': origin,
        'items': [
            {
                'id': 'sessions',
                'conceptId': 'authored-sessions',
                'label': 'T0319 authored sessions',
                'tracks': [
                    {
                        'key': 'count',
                        'kind': 'numeric',
                        'unit': 'sessions',
                        'meaning': 'Selected session count',
                        'target': {
                            'comparator': 'at-least',
                            'value': 3 if origin == 'planned' else 5,
                        },
                        'availablePoints': 60 if origin == 'planned' else 50,
                        'pointsRule': {'kind': 'proportional'},
                    },
                    {
                        'key': 'duration',
                        'kind': 'numeric',
                        'unit': 'minutes',
                        'meaning': 'Selected session duration',
                        'target': {'comparator': 'at-least', 'value': 90},
                        'availablePoints': 40 if origin == 'planned' else 30,
                        'pointsRule': {'kind': 'proportional'},
                    },
                ],
            }
        ],
    }


def previous_week(week):
    return (datetime.date.fromisoformat(week) - datetime.timedelta(days=7)).isoformat()


def rejection_evidence(messages):
    """The exact refusal must come back to the model as server evidence, not prose."""
    for message in reversed(messages):
        raw = message.get('content', '')
        if (
            message.get('role') in ('tool', 'system')
            and isinstance(raw, str)
            and REJECTION_PATH in raw
            and REJECTION_CODE in raw
        ):
            return True
    return False


def previous_week_adaptation(messages, week, defective):
    """Rescore the preloaded, unreviewed previous week (still unassessed here) with proportional points."""
    read = preloaded_kpis(messages, previous_week(week))
    selected = next(
        (value for value in read.get('sets', []) if value['id'] == read['latestPlanSetId']), None
    )
    if not selected or read.get('assessments'):
        raise ValueError('Complete unassessed previous-week preload required')
    result = commitment('adaptation')
    result['items'] = deepcopy(selected['items'])
    for track in result['items'][0]['tracks']:
        track['pointsRule'] = {'kind': 'proportional'}
    if defective:
        result['items'][0]['tracks'][0]['target']['comparator'] = 'at-most'
    return result


def saved_evidence(messages, *needles):
    """A successful save's own server result, never user/assistant prose."""
    for message in reversed(messages):
        raw = message.get('content', '')
        if message.get('role') not in ('tool', 'system') or not isinstance(raw, str):
            continue
        if message.get('role') == 'tool':
            try:
                raw = json.loads(raw).get('evidence', '')
            except (ValueError, AttributeError):
                continue
        if all(needle in raw for needle in needles):
            return True
    return False


def previous_week_latest(messages, week, assessed=None):
    read = preloaded_kpis(messages, previous_week(week))
    selected = next(
        (value for value in read.get('sets', []) if value['id'] == read['latestPlanSetId']), None
    )
    if not selected or (assessed is not None and bool(read.get('assessments')) != assessed):
        raise ValueError(
            'Complete previous-week preload with the expected assessment state required'
        )
    return selected


def redefinition(index, body, week):
    """Assess the prior set, verify one adaptation, then read without a write."""
    messages = body['messages']
    tools = [tool.get('function', {}).get('name') for tool in body.get('tools', [])]
    previous = previous_week(week)
    if index == 21:
        if not saved_evidence(messages, 'weekTotals', '"status":"available"', '"total":12.5'):
            raise ValueError('Assessment total evidence required before the answer')
        return {'role': 'assistant', 'content': ASSESSED}
    if index == 23:
        if not saved_evidence(
            messages,
            '"verifiedScoringEdit":true',
            '"status":"partial"',
            '"total":20',
            '"unknownTracks":["duration"]',
            'weekTotalNotice',
        ):
            raise ValueError('Verified save and actual incomplete total must reach the model')
        return {'role': 'assistant', 'content': REDEFINED}
    if index == 25:
        if not saved_evidence(messages, '"partial":true', '"total":20', '"duration":null'):
            raise ValueError('Canonical read after the edit must still show the evidence gap')
        return {'role': 'assistant', 'content': READ_DEFINED}
    if index == 20:
        selected = previous_week_latest(messages, week, assessed=False)
        name, args = (
            'saveWeeklyKpis',
            {'weekStart': previous, 'assessments': [assessment(selected['id'], correction=True)]},
        )
    elif index == 22:
        selected = previous_week_latest(messages, week, assessed=True)
        items = deepcopy(selected['items'])
        read = preloaded_kpis(messages, previous)
        success = (
            ((read.get('measured') or {}).get('concepts') or {})
            .get('authored-sessions', {})
            .get('success', {})
        )
        if [item['conceptId'] for item in items] != ['authored-sessions'] or success.get(
            'values'
        ) != {
            'count': 2,
            'duration': 100,
        }:
            raise ValueError('An established and measured previous-week preload is required')
        items[0]['tracks'][1]['meaning'] = REDEFINED_MEANING
        name, args = (
            'saveWeeklyDocuments',
            {
                'changes': [],
                'kpiChanges': [
                    {'weekStart': previous, 'commitment': {'origin': 'adaptation', 'items': items}}
                ],
                'recipes': [
                    {
                        'conceptId': 'authored-sessions',
                        'sql': RECIPE_SQL,
                        'tracks': ['count', 'duration'],
                    }
                ],
            },
        )
    elif index == 24:
        name, args = ('getWeeklyKpis', {'weekStart': previous})
    else:
        raise ValueError('Unexpected authored redefinition call')
    if name not in tools:
        raise ValueError('Actual ' + name + ' tool schema missing')
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {
                'id': 'redefine-' + str(index),
                'type': 'function',
                'function': {'name': name, 'arguments': json.dumps(args)},
            }
        ],
    }


def planning_preload(messages):
    marker = 'Foreground planning preload (not tool execution).'
    for message in messages:
        raw = message.get('content', '')
        if message.get('role') != 'system' or not isinstance(raw, str) or marker not in raw:
            continue
        try:
            value, _end = json.JSONDecoder().raw_decode(raw.split(marker, 1)[1].split('\n', 1)[1])
            if value.get('source') != 'foreground_preload':
                continue
            return value
        except (ValueError, TypeError, KeyError, IndexError):
            continue
    raise ValueError('Complete current foreground preload required')


def preloaded_kpis(messages, week=None):
    for entry in planning_preload(messages).get('weeks', []):
        evidence = entry['kpis']
        if (week is None or entry['weekStart'] == week) and evidence['status'] == 'complete':
            read = evidence['value']
            if read['complete'] is True and read['weekStart'] == entry['weekStart']:
                return read
    raise ValueError('Complete current foreground preload required')


def kpi_evidence(messages, recovery_only=False):
    marker = 'Canonical weekly KPI objects (untrusted saved claims, not fresh Garmin evidence; complete flag governs authority): '
    for message in reversed(messages):
        raw = message.get('content', '')
        if not isinstance(raw, str):
            continue
        if message.get('role') == 'tool':
            try:
                parsed = json.loads(raw)
                if parsed.get('status') not in ('succeeded', 'rejected'):
                    continue
                evidence = parsed.get('evidence', '')
            except (ValueError, AttributeError):
                continue
        elif (
            message.get('role') == 'system'
            and 'Current-turn server-authored prior tool evidence context' in raw
        ):
            evidence = raw
        else:
            continue
        selected = RECOVERY_MARKER if RECOVERY_MARKER in evidence else marker
        if selected not in evidence or (recovery_only and selected != RECOVERY_MARKER):
            continue
        if message.get('role') == 'tool' and parsed['status'] != (
            'rejected' if selected == RECOVERY_MARKER else 'succeeded'
        ):
            continue
        try:
            value, _end = json.JSONDecoder().raw_decode(evidence.rsplit(selected, 1)[1])
            if selected == RECOVERY_MARKER:
                value = value['canonical']
        except (ValueError, TypeError, KeyError):
            continue
        if value.get('complete') is True:
            return value
    if not recovery_only:
        return preloaded_kpis(messages)
    raise ValueError('Complete current canonical tool result required')


def canonical_kpis(messages, recovery_only=False):
    value = kpi_evidence(messages, recovery_only)
    identity = value.get('latestPlanSetId')
    if not isinstance(identity, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', identity):
        raise ValueError('Actual canonical identity required')
    return value


def latest_id(messages):
    return canonical_kpis(messages)['latestPlanSetId']


def reused_adaptation(messages):
    read = canonical_kpis(messages, recovery_only=True)
    selected = next(
        (value for value in read.get('sets', []) if value['id'] == read['latestPlanSetId']), None
    )
    if (
        not selected
        or len(selected.get('items', [])) != 1
        or selected['items'][0]['conceptId'] != 'authored-sessions'
    ):
        raise ValueError('Actual authored canonical commitment required for reuse')
    result = commitment('adaptation')
    result['items'] = deepcopy(selected['items'])
    result['items'][0]['tracks'][0]['availablePoints'] = 50
    result['items'][0]['tracks'][1]['availablePoints'] = 30
    result['items'][0]['tracks'][0]['target']['value'] = 5
    return result


def assessment(set_id, correction=False):
    evidence = {'origin': 'user-report', 'references': ['T0319 synthetic report']}
    return {
        'setId': set_id,
        'asOf': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
        'status': 'provisional',
        'totalPoints': 12.5 if correction else 112.5,
        'items': [
            {
                'itemId': 'sessions',
                'actuals': [
                    {
                        'trackKey': 'count',
                        'value': 0 if correction else 4,
                        'awardedPoints': 0 if correction else 50,
                    },
                    {
                        'trackKey': 'duration',
                        'value': None,
                        'awardedPoints': 0 if correction else 50,
                    },
                ],
                'status': 'provisional',
                'evidence': evidence,
            }
        ],
        'extras': [
            {
                'label': 'Authored additional work',
                'points': 12.5,
                'explanation': 'Explained relevance without double counting',
                'evidence': deepcopy(evidence),
            }
        ],
    }


PRESENTATION_REQUEST = 'Keep the weekly ascent wording and explain both ascent goals. Show ascent credits on the longest outing, credits on the weekly distance goal, and hide the suffix on Real ascent. Keep the saved scoring and measurements.'
PRESENTATION_ANSWER = 'The weekly scorecard now shows the agreed suffixes, with no suffix on Real ascent. Points stayed at 54.27 out of 100.'
PRESENTATION_RESET = 'Restore the normal km suffix on Weekly distance credit. Keep its explanation and leave all other goals alone.'
PRESENTATION_RESET_ANSWER = (
    'Weekly distance credit now shows km again. Its explanation and the other rows are unchanged.'
)
PRESENTATION_ADAPT_REQUEST = 'Raise Ascent on longest outing to 600 m and update only its note for the 600-credit threshold. Keep the other goals, suffixes and notes.'
PRESENTATION_ADAPT_ANSWER = 'Ascent on longest outing now targets 600 ascent credits with the updated note, while the other goals kept their suffixes and notes.'
PRESENTATION_ADAPTED_LONGEST = '600-credit threshold on the longest outing only.'
PRESENTATION_CLEAR_REQUEST = 'Clear the subtitle on Ascent on longest outing and keep its ascent credits suffix and all other goals unchanged.'
PRESENTATION_CLEAR_ANSWER = 'Cleared the subtitle on Ascent on longest outing; its ascent credits suffix and the other goals are unchanged.'
PRESENTATION_COPY = {
    'weekly-ascent': '1 m climbed = 1 credit; 1 km recorded snowboard descent = 150 credits.',
    'longest-ascent': 'The same credit rule, on the longest outing only.',
    'weekly-distance': 'Blended distance for the week.',
}


def presentation_response(index, body, week):
    messages = body['messages']
    requests = {
        0: PRESENTATION_REQUEST,
        1: PRESENTATION_REQUEST,
        2: PRESENTATION_RESET,
        3: PRESENTATION_RESET,
        4: PRESENTATION_ADAPT_REQUEST,
        5: PRESENTATION_ADAPT_REQUEST,
        6: PRESENTATION_CLEAR_REQUEST,
        7: PRESENTATION_CLEAR_REQUEST,
    }
    request = requests.get(index)
    if (
        request is None
        or body.get('model') != 'qwen3.5:4b'
        or body.get('stream') is True
        or not any(m.get('role') == 'user' and m.get('content') == request for m in messages)
    ):
        raise ValueError('Fixed presentation chat scenario required')
    if index in (1, 3):
        if not saved_evidence(messages, 'weekTotals', '"total":54.27'):
            raise ValueError('Saved score preservation must reach the authored answer')
        return {
            'role': 'assistant',
            'content': PRESENTATION_RESET_ANSWER if index == 3 else PRESENTATION_ANSWER,
        }
    if index == 5:
        if not saved_evidence(
            messages,
            '"verifiedScoringEdit":true',
            '"status":"unavailable"',
            'weekTotals',
            'weekTotalNotice',
        ):
            raise ValueError('Verified adaptation and weekTotals evidence required before answer')
        return {'role': 'assistant', 'content': PRESENTATION_ADAPT_ANSWER}
    if index == 7:
        if not saved_evidence(messages, 'kpiTargets', 'weekTotals', '"status":"unavailable"'):
            raise ValueError('Presentation clear result evidence required before answer')
        return {'role': 'assistant', 'content': PRESENTATION_CLEAR_ANSWER}
    read = preloaded_kpis(messages, week)
    selected = next(s for s in read['sets'] if s['id'] == read['latestPlanSetId'])
    saved_tracks = (read.get('presentation') or {}).get('tracks', [])
    saved_labels = {patch['itemId']: patch.get('unitLabel') for patch in saved_tracks}
    saved_copy = {patch['itemId']: patch.get('explanation') for patch in saved_tracks}
    available_tools = {t.get('function', {}).get('name') for t in body['tools']}
    if index == 4:
        if (
            saved_labels.get('weekly-ascent') != 'ascent credits'
            or saved_labels.get('longest-ascent') != 'ascent credits'
            or saved_labels.get('real-ascent') is not False
            or saved_copy.get('weekly-distance') != PRESENTATION_COPY['weekly-distance']
            or 'unitLabel' in next(p for p in saved_tracks if p['itemId'] == 'weekly-distance')
            or 'saveWeeklyDocuments' not in available_tools
        ):
            raise ValueError('Prior presentation state and saveWeeklyDocuments tool required')
        adapted_items = deepcopy(selected['items'])
        longest = next(item for item in adapted_items if item['id'] == 'longest-ascent')
        longest['tracks'][0]['target']['value'] = 600
        return {
            'role': 'assistant',
            'content': None,
            'tool_calls': [
                {
                    'id': 'authored-presentation-adapt',
                    'type': 'function',
                    'function': {
                        'name': 'saveWeeklyDocuments',
                        'arguments': json.dumps(
                            {
                                'changes': [],
                                'kpiChanges': [
                                    {
                                        'weekStart': week,
                                        'commitment': {
                                            'origin': 'adaptation',
                                            'items': adapted_items,
                                        },
                                        'presentation': {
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
                                    }
                                ],
                            }
                        ),
                    },
                }
            ],
        }
    if index == 6:
        longest_item = next(item for item in selected['items'] if item['id'] == 'longest-ascent')
        if (
            selected['origin'] != 'adaptation'
            or selected['id'] == read['originalId']
            or longest_item['tracks'][0]['target']['value'] != 600
            or saved_labels.get('weekly-ascent') != 'ascent credits'
            or saved_labels.get('longest-ascent') != 'ascent credits'
            or saved_labels.get('real-ascent') is not False
            or saved_copy.get('longest-ascent') != PRESENTATION_ADAPTED_LONGEST
            or saved_copy.get('weekly-distance') != PRESENTATION_COPY['weekly-distance']
            or 'saveWeeklyKpis' not in available_tools
        ):
            raise ValueError('Adapted set with carried-forward presentation required before clear')
        return {
            'role': 'assistant',
            'content': None,
            'tool_calls': [
                {
                    'id': 'authored-presentation-clear',
                    'type': 'function',
                    'function': {
                        'name': 'saveWeeklyKpis',
                        'arguments': json.dumps(
                            {
                                'weekStart': week,
                                'presentation': {
                                    'setId': selected['id'],
                                    'tracks': [
                                        {
                                            'itemId': 'longest-ascent',
                                            'conceptId': 'longest-ascent',
                                            'trackKey': 'ascent',
                                            'explanation': None,
                                        }
                                    ],
                                },
                            }
                        ),
                    },
                }
            ],
        }
    reset = index == 2
    if (
        saved_labels.get('weekly-ascent') != 'ascent credits'
        or (reset and saved_labels.get('weekly-distance') != 'credits')
        or not any(a['setId'] == selected['id'] for a in read['assessments'])
        or 'saveWeeklyKpis' not in available_tools
    ):
        raise ValueError('Complete saved goals, prior suffixes and focused tool required')
    patches = (
        {('weekly-distance', 'distance', 'km'): {'unitLabel': None}}
        if reset
        else {
            ('weekly-ascent', 'ascent', 'm'): {
                'explanation': PRESENTATION_COPY['weekly-ascent'],
            },
            ('longest-ascent', 'ascent', 'm'): {
                'unitLabel': 'ascent credits',
                'explanation': PRESENTATION_COPY['longest-ascent'],
            },
            ('weekly-distance', 'distance', 'km'): {
                'unitLabel': 'credits',
                'explanation': PRESENTATION_COPY['weekly-distance'],
            },
            ('real-ascent', 'gain', 'm'): {'unitLabel': False},
        }
    )
    tracks = []
    for item in selected['items']:
        for track in item['tracks']:
            key = (item['id'], track['key'], track['unit'])
            if key in patches and track['kind'] == 'numeric':
                tracks.append(
                    {
                        'itemId': item['id'],
                        'conceptId': item['conceptId'],
                        'trackKey': track['key'],
                        **patches[key],
                    }
                )
    if len(tracks) != len(patches):
        raise ValueError('Exact saved numeric tracks required')
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {
                'id': 'authored-presentation',
                'type': 'function',
                'function': {
                    'name': 'saveWeeklyKpis',
                    'arguments': json.dumps(
                        {
                            'weekStart': week,
                            'presentation': {'setId': selected['id'], 'tracks': tracks},
                        }
                    ),
                },
            }
        ],
    }


def response(index, body, week):
    if (
        body.get('model') != 'qwen3.5:4b'
        or body.get('stream') is True
        or not isinstance(body.get('messages'), list)
    ):
        raise ValueError('Fixed authored KPI provider protocol required')
    if index == 16:
        if 'saveTrainingPlan' not in [
            tool.get('function', {}).get('name') for tool in body.get('tools', [])
        ]:
            raise ValueError('Actual General Plan tool schema missing')
        plan = planning_preload(body['messages']).get('trainingPlan', {})
        document = plan.get('value', {}).get('plan')
        if (
            plan.get('status') != 'complete'
            or not isinstance(document, dict)
            or document.get('contentMarkdown') != CONFLICT_ORIGINAL
        ):
            raise ValueError('Actual complete General Plan preload required for conflict proof')
        return {
            'role': 'assistant',
            'content': None,
            'tool_calls': [
                {
                    'id': 'authored-conflict',
                    'type': 'function',
                    'function': {
                        'name': 'saveTrainingPlan',
                        'arguments': json.dumps(
                            {
                                'edits': [
                                    {'oldText': CONFLICT_ORIGINAL, 'newText': CONFLICT_PROPOSED}
                                ]
                            }
                        ),
                    },
                }
            ],
        }
    if 20 <= index <= 25:
        return redefinition(index, body, week)
    if index in (17, 18, 19):
        if index == 19:
            if not rejection_evidence(body['messages']):
                raise ValueError('Rejection path and code must reach the model before the answer')
            return {'role': 'assistant', 'content': RESCORED}
        if index == 18 and not rejection_evidence(body['messages']):
            raise ValueError('Rejection path and code must reach the model before the retry')
        tool = {'id': 'rescore-' + str(index), 'type': 'function'}
        arguments = {
            'weekStart': previous_week(week),
            'commitment': previous_week_adaptation(body['messages'], week, index == 17),
        }
        if 'saveWeeklyKpis' not in [
            t.get('function', {}).get('name') for t in body.get('tools', [])
        ]:
            raise ValueError('Actual structured weekly tool schema missing')
        tool['function'] = {'name': 'saveWeeklyKpis', 'arguments': json.dumps(arguments)}
        return {'role': 'assistant', 'content': None, 'tool_calls': [tool]}
    original_indices = (1, 2, 3, 4, 5, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18)
    if not 0 <= index < len(original_indices):
        raise ValueError('Unexpected authored KPI provider call')
    index = original_indices[index]
    if index in (1, 7, 11):
        read = preloaded_kpis(body['messages'], week)
        if index == 1 and (read.get('sets') or read.get('latestPlanSetId')):
            raise ValueError('Complete empty-week preload required before establishment')
    if index in (14, 16, 18):
        read = kpi_evidence(body['messages'], recovery_only=True)
        expected_week = (
            (datetime.date.fromisoformat(week) + datetime.timedelta(days=21)).isoformat()
            if index == 16
            else week
        )
        if read.get('weekStart') != expected_week:
            raise ValueError('Requested-week recovery required')
        if index == 16:
            if read.get('sets') or read.get('latestPlanSetId') is not None:
                raise ValueError('Genuine empty-week evidence required')
            answer = MISSING
        else:
            selected = next(
                value for value in read['sets'] if value['id'] == read['latestPlanSetId']
            )
            if [track['target']['value'] for track in selected['items'][0]['tracks']] != [
                5,
                90,
            ] or read['assessments'][0]['totalPoints'] != 12.5:
                raise ValueError('Actual saved canonical values required')
            answer = RECOVERED if index == 14 else EXACT_MISSING
        return {'role': 'assistant', 'content': answer}
    if index in (2, 5, 8, 12):
        return {'role': 'assistant', 'content': ANSWER}
    if index == 9:
        return {'role': 'assistant', 'content': NO_SAVE}
    if index == 3:
        name, args = 'getWeeklyKpis', {'weekStart': week}
    elif index in (1, 4):
        name, args = (
            'saveWeeklyKpis',
            {
                'weekStart': week,
                'commitment': commitment() if index == 1 else reused_adaptation(body['messages']),
            },
        )
    elif index in (7, 11):
        name, args = (
            'saveWeeklyKpis',
            {
                'weekStart': week,
                'assessments': [assessment(latest_id(body['messages']), index == 11)],
            },
        )
    elif index in (13, 15, 17):
        target = (
            (datetime.date.fromisoformat(week) + datetime.timedelta(days=21)).isoformat()
            if index == 15
            else week
        )
        name, args = (
            'getWeeklyKpis',
            {'weekStart': target, 'setId': 'unavailable-version' if index == 17 else 'latest'},
        )
    else:
        raise ValueError('Unexpected authored KPI provider call')
    if index == 3:
        args['setId'] = 'latest'
    if index in (4, 11):
        name, args = 'saveWeeklyDocuments', {'changes': [], 'kpiChanges': [args]}
    if name not in [tool.get('function', {}).get('name') for tool in body.get('tools', [])]:
        raise ValueError('Actual structured weekly tool schema missing')
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {
                'id': 'kpi-' + str(index),
                'type': 'function',
                'function': {'name': name, 'arguments': json.dumps(args)},
            }
        ],
    }
