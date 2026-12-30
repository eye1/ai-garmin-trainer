"""Actual native-owned JSON/NDJSON structured KPI saves with a finite authored provider."""

import argparse
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import signal
import time
import sqlite3
import uuid
import smoke_resources as resources
from chat_smoke import AuthoredProvider, api, seed_run, record_chat_measurement
from weekly_kpi_provider import (
    ANSWER,
    NO_SAVE,
    RECOVERED,
    MISSING,
    EXACT_MISSING,
    CONFLICT_ORIGINAL,
    CONFLICT_EXTERNAL,
    RESCORED,
    REJECTION_CODE,
    REJECTION_PATH,
    ASSESSED,
    REDEFINED,
    REDEFINED_MEANING,
    READ_DEFINED,
    PRESENTATION_REQUEST,
    PRESENTATION_ANSWER,
    PRESENTATION_COPY,
    PRESENTATION_RESET,
    PRESENTATION_RESET_ANSWER,
    PRESENTATION_ADAPT_REQUEST,
    PRESENTATION_ADAPT_ANSWER,
    PRESENTATION_ADAPTED_LONGEST,
    PRESENTATION_CLEAR_REQUEST,
    PRESENTATION_CLEAR_ANSWER,
    previous_week,
)
from weekly_kpi_smoke import enter_weekly, wait_kpis
from native_smoke import REPO, Observer, canonical, private_json, readonly, source_identity
from ordinary_identity import inventory_hash
from release_artifact import candidate_preparation
from ordinary_smoke import OrdinaryRun, private_directory
from release_smoke import audit
from smoke_input import prepare


def state(run, week):
    with contextlib.closing(readonly(run.database)) as db:
        row = db.execute('select state_json from weekly_kpi where week_start=?', (week,)).fetchone()
        return json.loads(row[0]) if row else None


def weekly_snapshot(run):
    """All weekly persistence, not just the selected KPI set, is read-only."""
    with contextlib.closing(readonly(run.database)) as db:
        return {
            table: db.execute('select * from ' + table + ' order by 1').fetchall()
            for table in [
                'weekly_artifact',
                'weekly_kpi',
                'weekly_kpi_track',
                'weekly_kpi_recipe',
                'weekly_kpi_measurement',
            ]
        }


def seed_auto_measurements(run, week):
    """Only the stopped exclusive synthetic run copy; no live/private input."""
    if run.child is not None or run.database.parent != run.root or run.database.is_symlink():
        raise ValueError('Stopped exclusive run copy required')
    start = int(
        datetime.datetime.fromisoformat(week).replace(tzinfo=datetime.timezone.utc).timestamp()
        * 1000
    )
    recipe = {
        'conceptId': 'authored-sessions',
        'version': 1,
        'sql': "select count(*) as count, sum(duration_sec) / 60.0 as duration from activity where sport in ('hiking','walking') and started_at >= :week_start_ms and started_at < :week_end_ms",
        'tracks': [
            {'key': key, 'signature': json.dumps(['numeric', unit, meaning], separators=(',', ':'))}
            for key, unit, meaning in [
                ('count', 'sessions', 'Selected session count'),
                ('duration', 'minutes', 'Selected session duration'),
            ]
        ],
        'savedAt': week + 'T00:00:00Z',
    }
    with contextlib.closing(sqlite3.connect(run.database)) as db:
        db.execute(
            'insert into weekly_kpi_recipe(concept_id,version,recipe_json) values (?,?,?)',
            ('authored-sessions', 1, json.dumps(recipe)),
        )
        for index in [1, 2]:
            db.execute(
                'insert into activity(id,garmin_id,name,sport,started_at,local_date,duration_sec) values (?,?,?,?,?,?,?)',
                (
                    'T0336-' + str(index),
                    'T0336-' + str(index),
                    'Authored point measurement',
                    'hiking',
                    start + index * 60000,
                    week,
                    4500,
                ),
            )
        db.commit()
        if (
            db.execute('pragma integrity_check').fetchone()[0] != 'ok'
            or db.execute('pragma foreign_key_check').fetchone()
        ):
            raise ValueError('Authored automatic-point copy integrity failed')


def seed_previous_week(run, week):
    """Authored unreviewed, unassessed previous week with a planned original and an adaptation."""
    if run.child is not None or run.database.parent != run.root or run.database.is_symlink():
        raise ValueError('Stopped exclusive run copy required')
    previous = previous_week(week)
    sets = []
    for set_id, origin, points, target in [
        ('T0401-original', 'planned', (60, 40), 3),
        ('T0401-adapted', 'adaptation', (50, 30), 5),
    ]:
        tracks = [
            {
                'key': key,
                'kind': 'numeric',
                'unit': unit,
                'meaning': meaning,
                'target': {'comparator': 'at-least', 'value': value},
                'availablePoints': allocation,
            }
            for (key, unit, meaning, value), allocation in zip(
                [
                    ('count', 'sessions', 'Selected session count', target),
                    ('duration', 'minutes', 'Selected session duration', 90),
                ],
                points,
                strict=True,
            )
        ]
        sets.append(
            {
                'id': set_id,
                'origin': origin,
                'savedAt': previous + 'T08:00:00.000Z',
                'items': [
                    {
                        'id': 'sessions',
                        'conceptId': 'authored-sessions',
                        'label': 'T0319 authored sessions',
                        'tracks': tracks,
                    }
                ],
            }
        )
    value = {
        'revision': 'T0401-previous-week',
        'timeZone': 'UTC',
        'originalId': 'T0401-original',
        'latestId': 'T0401-adapted',
        'reviewDefinedId': None,
        'sets': sets,
        'assessments': [],
    }
    start = int(
        datetime.datetime.fromisoformat(previous).replace(tzinfo=datetime.timezone.utc).timestamp()
        * 1000
    )
    with contextlib.closing(sqlite3.connect(run.database)) as db:
        db.execute(
            'insert into weekly_kpi(week_start,state_json) values (?,?)',
            (previous, json.dumps(value)),
        )
        for index, (sport, seconds) in enumerate([('hiking', 4500), ('walking', 1500)]):
            db.execute(
                'insert into activity(id,garmin_id,name,sport,started_at,local_date,duration_sec) values (?,?,?,?,?,?,?)',
                (
                    'T0407-' + str(index),
                    'T0407-' + str(index),
                    'Authored previous-week outing',
                    sport,
                    start + (index + 1) * 60000,
                    previous,
                    seconds,
                ),
            )
        db.commit()
        if (
            db.execute('pragma integrity_check').fetchone()[0] != 'ok'
            or db.execute('pragma foreign_key_check').fetchone()
        ):
            raise ValueError('Authored previous-week copy integrity failed')


def exercise(run, provider, receipt):
    conversation = 'T0319-authored-' + str(uuid.uuid4())
    evidence = []
    receipt['outcomes'] = evidence
    receipt['conversation'] = conversation
    original = None
    for action, stream in [
        ('establish', False),
        ('adapt', True),
        ('assess', False),
        ('no-save', True),
        ('correct', False),
    ]:
        receipt['lastAction'] = action
        before = state(run, provider.week)
        prompt = (
            'Authored draft only; do not save.'
            if action == 'no-save'
            else 'Authored structured weekly ' + action + '.'
        )
        started = time.monotonic()
        raw = api(
            run,
            'POST',
            '/api/chat',
            {
                'conversationId': conversation,
                'message': prompt,
                'timeZone': 'UTC',
                'stream': stream,
            },
        )
        record_chat_measurement(run, provider, conversation, started)
        expected = NO_SAVE if action == 'no-save' else ANSWER
        if stream:
            events = [json.loads(line) for line in raw.splitlines() if line]
            if (
                ''.join(e.get('textDelta', '') for e in events if e.get('type') == 'delta')
                != expected
                or any(e.get('type') == 'error' for e in events)
                or not any(e.get('type') == 'done' for e in events)
            ):
                raise ValueError('Actual NDJSON KPI answer failed')
        else:
            value = json.loads(raw)
            receipt['lastToolSteps'] = [
                {key: step.get(key) for key in ['tool', 'status', 'reason']}
                for step in value.get('toolSteps', [])
            ]
            if value['assistant']['content'] != expected or [
                (s['tool'], s['status']) for s in value['toolSteps']
            ] != [
                ('saveWeeklyDocuments' if action == 'correct' else 'saveWeeklyKpis', 'succeeded'),
            ]:
                raise ValueError('Actual JSON KPI tool sequence failed')
        if action == 'adapt':
            with contextlib.closing(readonly(run.database)) as db:
                grounding = json.loads(
                    db.execute(
                        "select grounding_json from message where conversation_id=? and role='assistant' order by created_at desc limit 1",
                        (conversation,),
                    ).fetchone()[0]
                )
            steps = grounding.get('toolSteps', [])
            if [(step['tool'], step['status']) for step in steps] != [
                ('getWeeklyKpis', 'rejected'),
                ('saveWeeklyDocuments', 'succeeded'),
            ] or steps[0].get('reason') != 'kpi_set_unavailable':
                raise ValueError(
                    'Actual independent read recovery did not precede the single normal save'
                )
            receipt['readCorrection'] = {
                'rejectedRead': 'kpi_set_unavailable',
                'deterministicCanonicalRecovery': True,
                'correctiveDiscoveryCall': False,
                'singleConfirmedSave': True,
                'transport': 'NDJSON',
            }
        saved = state(run, provider.week)
        points = json.loads(
            api(run, 'GET', '/api/weekly?weekStart=' + provider.week + '&timeZone=UTC')
        )['kpis']['points']
        if action in ['establish', 'adapt']:
            expected_points = 80 if action == 'establish' else 50
            if (
                saved['assessments']
                or points['total'] != expected_points
                or not points['automatic']
                or not points['provisional']
            ):
                raise ValueError(
                    'Post-save refresh did not publish common automatic points without manual Refresh'
                )
            if any(
                track.get('pointsRule') != {'kind': 'proportional'}
                for track in saved['sets'][-1]['items'][0]['tracks']
            ):
                raise ValueError('Adaptation dropped actual canonical rule metadata')
        elif action in ['assess', 'correct']:
            if points['automatic'] or points['total'] != (112.5 if action == 'assess' else 12.5):
                raise ValueError('Reviewed override did not win over measured automatic points')
        if action == 'establish':
            if not saved or saved['originalId'] != saved['latestId'] or saved['assessments']:
                raise ValueError('Initial structured commitment failed')
            original = saved['originalId']
        elif saved['originalId'] != original:
            raise ValueError('Original baseline changed')
        if action == 'adapt' and (saved['latestId'] == original or len(saved['sets']) != 2):
            raise ValueError('Adaptation identity failed')
        if action == 'assess' and (
            saved['assessments'][0]['setId'] != saved['latestId']
            or saved['assessments'][0]['totalPoints'] != 112.5
            or saved['assessments'][0]['items'][0]['actuals'][1]['value'] is not None
            or [
                actual.get('awardedPoints')
                for actual in saved['assessments'][0]['items'][0]['actuals']
            ]
            != [50, 50]
            or 'awardedPoints' in saved['assessments'][0]['items'][0]
            or [track.get('availablePoints') for track in saved['sets'][-1]['items'][0]['tracks']]
            != [50, 30]
            or 'availablePoints' in saved['sets'][-1]['items'][0]
        ):
            raise ValueError('Latest-plan above100/unknown per-measurement assessment failed')
        if action == 'no-save' and saved != before:
            raise ValueError('No-save changed structured state')
        if action == 'correct' and (
            saved['assessments'][0]['totalPoints'] != 12.5
            or saved['assessments'][0]['items'][0]['actuals'][0]['value'] != 0
            or len(saved['assessments']) != 1
            or saved['sets'] != before['sets']
        ):
            raise ValueError('Focused correction/reference preservation failed')
        with contextlib.closing(readonly(run.database)) as db:
            if db.execute('select count(*) from weekly_kpi_track').fetchone()[0] != 2:
                raise ValueError('Canonical identity reuse fragmented track inventory')
        if action == 'adapt' and [
            (
                item['conceptId'],
                item['label'],
                [
                    (track['key'], track['kind'], track['unit'], track['meaning'])
                    for track in item['tracks']
                ],
            )
            for item in saved['sets'][-1]['items']
        ] != [
            (
                item['conceptId'],
                item['label'],
                [
                    (track['key'], track['kind'], track['unit'], track['meaning'])
                    for track in item['tracks']
                ],
            )
            for item in before['sets'][-1]['items']
        ]:
            raise ValueError('Adaptation did not reuse discovered canonical identity/name/meaning')
        for saved_set in saved['sets']:
            if 'provenance' in saved_set or any(
                any(
                    key in item
                    for key in ['definition', 'selection', 'evidenceRequired', 'scoring']
                )
                for item in saved_set['items']
            ):
                raise ValueError('Redundant generation fields were not actually omitted')
        if any(
            'explanation' in result
            or any(
                'explanation' in item
                or 'qualification' in item['evidence']
                or 'limitations' in item['evidence']
                for item in result['items']
            )
            for result in saved['assessments']
        ):
            raise ValueError('Assessment omission contract failed')
        evidence.append(
            {
                'action': action,
                'tool': 'saveWeeklyDocuments'
                if action in ['adapt', 'correct']
                else 'saveWeeklyKpis'
                if action != 'no-save'
                else None,
                'transport': 'NDJSON' if stream else 'JSON',
                'http': 200,
                'storedOutcomeVerified': True,
                'redundantFieldsOmitted': True,
            }
        )
    for index, (action, expected) in enumerate(
        [
            ('ordinary-recovery', RECOVERED),
            ('missing-week', MISSING),
            ('explicit-unavailable-version', EXACT_MISSING),
        ]
    ):
        receipt['lastAction'] = action
        before = weekly_snapshot(run)
        started = time.monotonic()
        raw = json.loads(
            api(
                run,
                'POST',
                '/api/chat',
                {
                    'conversationId': conversation,
                    'message': {
                        'ordinary-recovery': 'What are my saved KPI targets this week?',
                        'missing-week': 'What KPIs are saved three weeks from now?',
                        'explicit-unavailable-version': 'Read the exact saved unavailable-version, not another version.',
                    }[action],
                    'timeZone': 'UTC',
                    'stream': False,
                },
            )
        )
        record_chat_measurement(run, provider, conversation, started)
        steps = raw.get('toolSteps', [])
        if (
            raw['assistant']['content'] != expected
            or len(steps) != 1
            or steps[0]['tool'] != 'getWeeklyKpis'
            or steps[0]['status'] != 'rejected'
            or steps[0].get('reason') != 'kpi_set_unavailable'
        ):
            raise ValueError('Actual deterministic read-only recovery/absence failed')
        if weekly_snapshot(run) != before:
            raise ValueError(
                'Read recovery changed weekly documents, KPIs, recipes or measurements'
            )
        receipt['readOnlyWeeklyPersistence'] = True
        receipt['backSync'] = (
            'verified no-op on authored disposable state; no schema/data reinterpretation or primary access'
        )
        with contextlib.closing(readonly(run.database)) as db:
            counts = dict(
                db.execute(
                    'select role,count(*) from message where conversation_id=? group by role',
                    (conversation,),
                ).fetchall()
            )
        if counts != {'user': 6 + index, 'assistant': 6 + index}:
            raise ValueError('Recovery chat was not persisted exactly once')
        evidence.append(
            {
                'action': action,
                'transport': 'JSON',
                'http': 200,
                'readOnly': True,
                'correctiveDiscoveryCall': False,
                'exactlyOncePersistence': True,
            }
        )
    if len(provider.calls) != 16:
        raise ValueError('Unexpected authored provider call count')
    return (
        conversation,
        evidence,
        hashlib.sha256(json.dumps(state(run, provider.week), sort_keys=True).encode()).hexdigest(),
    )


def exercise_preload_conflict(run, provider, receipt):
    before = weekly_snapshot(run)
    api(run, 'PUT', '/api/training-plan', {'contentMarkdown': CONFLICT_ORIGINAL})
    conversation = 'authored-preload-conflict-' + str(uuid.uuid4())
    provider.conflict_run = run
    started = time.monotonic()
    result = json.loads(
        api(
            run,
            'POST',
            '/api/chat',
            {
                'conversationId': conversation,
                'message': 'Replace the authored conflict original with the authored stale proposal.',
                'timeZone': 'UTC',
            },
        )
    )
    record_chat_measurement(run, provider, conversation, started)
    if [
        (step['tool'], step['status'], step.get('reason')) for step in result.get('toolSteps', [])
    ] != [('saveTrainingPlan', 'rejected', 'training_plan_changed_read_again')]:
        raise ValueError('Concurrent General Plan edit did not reject stale preloaded save')
    if (
        json.loads(api(run, 'GET', '/api/training-plan'))['plan']['contentMarkdown']
        != CONFLICT_EXTERNAL
        or weekly_snapshot(run) != before
    ):
        raise ValueError('Conflict proof changed external plan or weekly data')
    with contextlib.closing(readonly(run.database)) as db:
        counts = db.execute(
            'select role,count(*) from message where conversation_id=? group by role',
            (conversation,),
        ).fetchall()
    if sorted(counts) != [('assistant', 1), ('user', 1)]:
        raise ValueError('Conflict history was not persisted once')
    receipt['preloadedConflict'] = {
        'conversation': conversation,
        'rejectedStaleSave': True,
        'externalEditPreserved': True,
        'weeklyDataUnchanged': True,
        'providerCalls': 1,
    }


def exercise_previous_week(run, provider, receipt):
    """Past-week rescoring with one visible refusal and one corrected retry."""
    previous = previous_week(provider.week)
    before = state(run, previous)
    other = weekly_snapshot(run)['weekly_artifact']
    conversation = 'T0401-previous-week-' + str(uuid.uuid4())
    started = time.monotonic()
    result = json.loads(
        api(
            run,
            'POST',
            '/api/chat',
            {
                'conversationId': conversation,
                'message': 'Rescore last week with proportional points.',
                'timeZone': 'UTC',
            },
        )
    )
    record_chat_measurement(run, provider, conversation, started)
    steps = [(s['tool'], s['status'], s.get('reason')) for s in result.get('toolSteps', [])]
    if steps != [
        ('saveWeeklyKpis', 'rejected', REJECTION_CODE),
        ('saveWeeklyKpis', 'succeeded', None),
    ]:
        raise ValueError('Previous-week rejection then corrected retry failed: ' + repr(steps))
    if REJECTION_PATH not in result['toolSteps'][0]['summary']:
        raise ValueError('Rejection summary did not name the exact path')
    if result['assistant']['content'] != RESCORED:
        raise ValueError('Previous-week answer failed')
    saved = state(run, previous)
    latest = next(item for item in saved['sets'] if item['id'] == saved['latestId'])
    if (
        len(saved['sets']) != len(before['sets']) + 1
        or saved['originalId'] != before['originalId']
        or saved['assessments']
        or latest['origin'] != 'adaptation'
        or any(
            track.get('pointsRule') != {'kind': 'proportional'}
            for track in latest['items'][0]['tracks']
        )
        or weekly_snapshot(run)['weekly_artifact'] != other
    ):
        raise ValueError('Previous-week adaptation was not stored exactly once')
    with contextlib.closing(readonly(run.database)) as db:
        grounding = json.loads(
            db.execute(
                "select grounding_json from message where conversation_id=? and role='assistant' order by created_at desc limit 1",
                (conversation,),
            ).fetchone()[0]
        )
        counts = dict(
            db.execute(
                'select role,count(*) from message where conversation_id=? group by role',
                (conversation,),
            ).fetchall()
        )
    traced = [
        step
        for step in grounding['debugTrace']['toolSteps']
        if step['tool'] == 'saveWeeklyKpis' and step['status'] == 'rejected'
    ]
    if (
        len(traced) != 1
        or traced[0]['detail']['path'] != REJECTION_PATH
        or traced[0]['validatedInput']['weekStart'] != previous
        or counts != {'user': 1, 'assistant': 1}
    ):
        raise ValueError('Rejected save was not kept with its path and full input')
    receipt['previousWeekRescoring'] = {
        'conversation': conversation,
        'rejectedBeforeWrite': REJECTION_CODE,
        'rejectedPath': REJECTION_PATH,
        'correctedRetrySaved': True,
        'debugTraceKeptRejectedInput': True,
        'providerCalls': 3,
    }
    return (
        conversation,
        hashlib.sha256(json.dumps(saved, sort_keys=True).encode()).hexdigest(),
    )


def measurement(run, week):
    with contextlib.closing(readonly(run.database)) as db:
        row = db.execute(
            'select state_json from weekly_kpi_measurement where week_start=?', (week,)
        ).fetchone()
    success = (json.loads(row[0]) if row else {}).get('concepts', {}).get('authored-sessions', {})
    return success.get('success') or {}


def redefinition_turn(run, provider, message, tool, answer, prefix='T0407-redefinition'):
    conversation = prefix + '-' + str(uuid.uuid4())
    started = time.monotonic()
    result = json.loads(
        api(
            run,
            'POST',
            '/api/chat',
            {'conversationId': conversation, 'message': message, 'timeZone': 'UTC'},
        )
    )
    record_chat_measurement(run, provider, conversation, started)
    steps = [(s['tool'], s['status'], s.get('reason')) for s in result.get('toolSteps', [])]
    if steps != [(tool, 'succeeded', None)] or result['assistant']['content'] != answer:
        raise ValueError('Redefinition turn failed: ' + repr(steps))
    return conversation, result['toolSteps'][0]['summary']


def exercise_redefinition(run, provider, receipt):
    """One verified edit after an exact-set assessment, then read without a write."""
    previous = previous_week(provider.week)
    before = state(run, previous)
    current_before = (state(run, provider.week), measurement(run, provider.week))
    conversations = []
    conversation, summary = redefinition_turn(
        run, provider, 'Record the corrected assessment for last week.', 'saveWeeklyKpis', ASSESSED
    )
    conversations.append(conversation)
    assessed = state(run, previous)
    if (
        assessed['sets'] != before['sets']
        or [a['setId'] for a in assessed['assessments']] != [before['latestId']]
        or '12.5 / 80 points' not in summary
    ):
        raise ValueError('The assessment must stay attached to its exact saved set')
    before_edit = weekly_snapshot(run)
    conversation, summary = redefinition_turn(
        run,
        provider,
        'For last week, apply the agreed change: count those sessions as before, but only credit duration with recorded ascent. Keep the same goals and weights.',
        'saveWeeklyDocuments',
        REDEFINED,
    )
    conversations.append(conversation)
    redefined = state(run, previous)
    latest = next(s for s in redefined['sets'] if s['id'] == redefined['latestId'])
    read = json.loads(api(run, 'GET', '/api/weekly?weekStart=' + previous + '&timeZone=UTC'))[
        'kpis'
    ]
    measured = measurement(run, previous)
    after_edit = weekly_snapshot(run)
    if (
        latest['items'][0]['conceptId'] != 'authored-sessions'
        or latest['items'][0]['tracks'][1]['meaning'] != REDEFINED_MEANING
        or redefined['originalId'] != before['originalId']
        or redefined['sets'][:-1] != assessed['sets']
        or redefined['assessments'] != assessed['assessments']
        or after_edit['weekly_artifact'] != before_edit['weekly_artifact']
        or after_edit['weekly_kpi_track'] != before_edit['weekly_kpi_track']
        or len(after_edit['weekly_kpi_recipe']) != len(before_edit['weekly_kpi_recipe']) + 1
        or (state(run, provider.week), measurement(run, provider.week)) != current_before
        or measured.get('recipeVersion') != 2
        or measured.get('status') != 'incomplete'
        or measured.get('values') != {'count': 2, 'duration': None}
        or read['points']['total'] != 20
        or not read['points']['partial']
        or 'Partial 20 / 80 points' not in summary
    ):
        raise ValueError('Verified redefinition, immediate partial score or preservation failed')
    conversation, _ = redefinition_turn(
        run, provider, 'Read the saved score without changing it.', 'getWeeklyKpis', READ_DEFINED
    )
    conversations.append(conversation)
    progress = json.loads(
        api(
            run,
            'GET',
            '/api/weekly?view=progress&from='
            + previous
            + '&through='
            + provider.week
            + '&timeZone=UTC',
        )
    )
    concepts = [
        next(s for s in w['kpis']['sets'] if s['id'] == w['kpis']['latestPlanSetId'])['items'][0][
            'conceptId'
        ]
        for w in progress['weeks']
    ]
    if concepts != ['authored-sessions', 'authored-sessions'] or weekly_snapshot(run) != after_edit:
        raise ValueError('Progress continuity or read-only verification failed')
    receipt['redefinition'] = {
        'conversations': conversations,
        'savedEditAttempts': 1,
        'priorAssessmentPreserved': True,
        'redefinedOnOriginalIdentity': True,
        'trackSignaturesUnrewritten': True,
        'previousWeekRecipeVersion': 2,
        'otherWeekUnchanged': True,
        'measuredTotal': 20,
        'partialWithUnknownDuration': True,
        'readOnlyFollowup': True,
        'providerCalls': 6,
    }
    return conversations, hashlib.sha256(
        json.dumps([redefined, measured], sort_keys=True).encode()
    ).hexdigest()


def seed_presentation(run, week):
    if run.child is not None or run.database.parent != run.root or run.database.is_symlink():
        raise ValueError('Stopped exclusive run copy required')
    stamp = (
        datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec='milliseconds')
        .replace('+00:00', 'Z')
    )
    previous = previous_week(week)
    goals = [
        ('weekly-ascent', 'Weekly ascent credit', 'ascent', 'm', 1000, 685.38, 34.27),
        ('longest-ascent', 'Ascent on longest outing', 'ascent', 'm', 500, 400.05, 20),
        ('weekly-distance', 'Weekly distance credit', 'distance', 'km', 30, 23.5, None),
        ('zones', 'Z1+Z2', 'duration', 's', None, None, None),
        ('real-ascent', 'Real ascent', 'gain', 'm', 120, 100, None),
    ]
    items = [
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
                    'availablePoints': None if award is None else 50,
                }
            ],
        }
        for id_, label, key, unit, target, _actual, award in goals
    ]
    actuals = [
        {
            'itemId': id_,
            'actuals': [{'trackKey': key, 'value': actual, 'awardedPoints': award}],
            'status': 'provisional',
            'evidence': {'origin': 'recorded-source', 'references': ['Authored weekly proof']},
        }
        for id_, _label, key, _unit, _target, actual, award in goals
    ]
    with contextlib.closing(sqlite3.connect(run.database)) as db, db:
        for date in (week, previous, previous_week(previous)):
            revision = 'authored-' + date
            set_id = revision + '-set'
            legacy = (
                {
                    'presentations': [
                        {
                            'setId': set_id,
                            'tracks': [
                                presentation_track(
                                    'weekly-ascent', 'ascent', unitLabel='ascent credits'
                                )
                            ],
                        }
                    ]
                }
                if date == week
                else {}
            )
            db.execute(
                'insert into weekly_kpi values (?, ?)',
                (
                    date,
                    json.dumps(
                        {
                            'revision': revision,
                            'timeZone': 'UTC',
                            'originalId': set_id,
                            'latestId': set_id,
                            'reviewDefinedId': None,
                            **legacy,
                            'sets': [
                                {
                                    'id': set_id,
                                    'origin': 'planned',
                                    'savedAt': stamp,
                                    'items': items,
                                }
                            ],
                            'assessments': [
                                {
                                    'setId': set_id,
                                    'revision': revision + '-assessment',
                                    'savedAt': stamp,
                                    'asOf': stamp,
                                    'status': 'provisional',
                                    'items': actuals,
                                    'extras': [],
                                    'totalPoints': 54.27,
                                }
                            ],
                        }
                    ),
                ),
            )
            db.execute(
                'insert into weekly_kpi_measurement values (?, ?)',
                (
                    date,
                    json.dumps(
                        {
                            'weekStart': date,
                            'timeZone': 'UTC',
                            'revision': revision + '-measured',
                            'concepts': {
                                'zones': {
                                    'success': {
                                        'recipeVersion': 1,
                                        'status': 'incomplete',
                                        'values': {'duration': 2954},
                                        'signatures': {'duration': '["numeric","s","Z1+Z2"]'},
                                        'measuredAt': stamp,
                                        'asOf': stamp,
                                        'basis': 'authored',
                                    }
                                }
                            },
                        }
                    ),
                ),
            )
            if date != previous_week(previous):
                plan = {
                    'title': 'T0321 authored plan',
                    'revision': revision + '-plan',
                    'savedAt': stamp,
                    'contentMarkdown': 'Independently authored coaching notes: keep sessions comfortable and take breaks when needed.',
                }
                db.execute(
                    'insert into weekly_artifact values (?, ?)',
                    (
                        date,
                        json.dumps(
                            {
                                'weekStart': date,
                                'timeZone': 'UTC',
                                'revision': revision + '-doc',
                                'original': plan,
                                'latest': plan,
                                'review': dict(
                                    plan,
                                    revision=revision + '-review',
                                    asOf=stamp,
                                    planRevision=plan['revision'],
                                )
                                if date == previous
                                else None,
                            }
                        ),
                    ),
                )
        for item in items:
            track = item['tracks'][0]
            db.execute(
                'insert into weekly_kpi_track values (?, ?, ?)',
                (
                    item['conceptId'],
                    track['key'],
                    json.dumps(
                        [track['kind'], track['unit'], track['meaning']],
                        separators=(',', ':'),
                    ),
                ),
            )
        zones_recipe = {
            'conceptId': 'zones',
            'version': 1,
            'sql': 'select coalesce(max(duration_sec), 2954) as duration, 1 as missing_source from activity where started_at >= :week_start_ms and started_at < :week_end_ms',
            'tracks': [{'key': 'duration', 'signature': '["numeric","s","Z1+Z2"]'}],
            'savedAt': stamp,
        }
        db.execute(
            'insert into weekly_kpi_recipe values (?, ?, ?)',
            ('zones', 1, json.dumps(zones_recipe)),
        )
        if (
            db.execute('pragma integrity_check').fetchone()[0] != 'ok'
            or db.execute('pragma foreign_key_check').fetchone()
        ):
            raise ValueError('Presentation copy integrity failed')


def presentation_track(item, key, **copy):
    return {'itemId': item, 'conceptId': item, 'trackKey': key, **copy}


def presentation_captures(run, captures, view):
    for preset in ('wide', 'narrow'):
        run.command({'type': 'setViewport', 'preset': preset})
        observed = run.command({'type': 'weeklyKpis', 'action': 'frame'})
        if not (observed['ready'] and observed['contained']):
            raise ValueError('Authored suffix scorecard did not fit the native viewport')
        captures.append(
            {
                'state': view,
                'preset': preset,
                **run.command({'type': 'captureView', 'view': 'weeklyKpis', 'preset': preset}),
            }
        )


def exercise_presentation(run, provider, receipt):
    week = provider.week
    previous = previous_week(week)
    weekly_path = '/api/weekly?timeZone=UTC&weekStart='
    progress_path = f'/api/weekly?view=progress&from={previous}&through={week}&timeZone=UTC'
    before = json.loads(api(run, 'GET', weekly_path + week))['kpis']
    history = json.loads(api(run, 'GET', progress_path))
    stored = state(run, week)

    def other_rows():
        rows = weekly_snapshot(run)
        rows['weekly_kpi'] = [(date, value) for date, value in rows['weekly_kpi'] if date != week]
        return rows

    rows = other_rows()
    set_id = before['latestPlanSetId']
    legacy = presentation_track('weekly-ascent', 'ascent', unitLabel='ascent credits')
    if (
        before.get('presentation') != {'setId': set_id, 'tracks': [legacy]}
        or before['points']['total'] != 54.27
    ):
        raise ValueError('Expected legacy suffix and reviewed points before the edit')
    distance = presentation_track(
        'weekly-distance', 'distance', explanation=PRESENTATION_COPY['weekly-distance']
    )
    unchanged = [
        dict(legacy, explanation=PRESENTATION_COPY['weekly-ascent']),
        presentation_track(
            'longest-ascent',
            'ascent',
            unitLabel='ascent credits',
            explanation=PRESENTATION_COPY['longest-ascent'],
        ),
    ]
    hidden = presentation_track('real-ascent', 'gain', unitLabel=False)
    prior_tracks = [*unchanged, hidden, distance]
    adapted_tracks = [
        unchanged[0],
        hidden,
        distance,
        presentation_track(
            'longest-ascent',
            'ascent',
            unitLabel='ascent credits',
            explanation=PRESENTATION_ADAPTED_LONGEST,
        ),
    ]
    cleared_tracks = [
        unchanged[0],
        hidden,
        distance,
        presentation_track('longest-ascent', 'ascent', unitLabel='ascent credits'),
    ]
    captures = receipt['captures'] = []
    conversations = receipt['conversations'] = []
    last_revision = before['revision']
    enter_weekly(run)
    for index, (view, tool, request, answer, tracks) in enumerate(
        (
            (
                'custom-and-hidden',
                'saveWeeklyKpis',
                PRESENTATION_REQUEST,
                PRESENTATION_ANSWER,
                [*unchanged, dict(distance, unitLabel='credits'), hidden],
            ),
            (
                'restored-default',
                'saveWeeklyKpis',
                PRESENTATION_RESET,
                PRESENTATION_RESET_ANSWER,
                prior_tracks,
            ),
        ),
        start=1,
    ):
        run.command({'type': 'click', 'target': 'Back to chat'})
        run.wait(lambda value: value['view'] == 'Trainer', 'Trainer before suffix save')
        conversation, _summary = redefinition_turn(
            run, provider, request, tool, answer, prefix='T0513-presentation'
        )
        conversations.append(conversation)
        saved = json.loads(api(run, 'GET', weekly_path + week))['kpis']
        revision = saved['revision']
        presentation = {'setId': set_id, 'tracks': tracks}
        if (
            saved != dict(before, revision=revision, presentation=presentation)
            or revision == last_revision
            or state(run, week) != dict(stored, revision=revision, presentations=[presentation])
            or other_rows() != rows
        ):
            raise ValueError(
                'Only exact current-week presentation and concurrency revision may change'
            )
        last_revision = revision
        history['latestPlan']['revision'] = revision
        next(entry['kpis'] for entry in history['weeks'] if entry['weekStart'] == week)[
            'revision'
        ] = revision
        old_boot = run.boot
        run.stop()
        run.start(run.binary)
        if (
            run.boot == old_boot
            or len(provider.calls) != index * 2
            or json.loads(api(run, 'GET', weekly_path + week))['kpis'] != saved
            or json.loads(api(run, 'GET', progress_path)) != history
            or json.loads(api(run, 'GET', weekly_path + previous))['kpis'].get('presentation')
            is not None
        ):
            raise ValueError('Native reopen failed to preserve presentation, scores or Progress')
        enter_weekly(run)
        presentation_captures(run, captures, view)

    prior_presentation = {'setId': set_id, 'tracks': prior_tracks}
    adapted_set_id = None
    for index, (view, tool, request, answer, expected_summary, tracks) in enumerate(
        (
            (
                'adapted-updated-subtitle',
                'saveWeeklyDocuments',
                PRESENTATION_ADAPT_REQUEST,
                PRESENTATION_ADAPT_ANSWER,
                'and scorecard presentation with verified calculations',
                adapted_tracks,
            ),
            (
                'cleared-edited-subtitle',
                'saveWeeklyKpis',
                PRESENTATION_CLEAR_REQUEST,
                PRESENTATION_CLEAR_ANSWER,
                'Weekly scorecard presentation saved',
                cleared_tracks,
            ),
        ),
        start=3,
    ):
        run.command({'type': 'click', 'target': 'Back to chat'})
        run.wait(lambda value: value['view'] == 'Trainer', 'Trainer before adaptation save')
        conversation, summary = redefinition_turn(
            run, provider, request, tool, answer, prefix='T0513-presentation'
        )
        if expected_summary not in summary:
            raise ValueError('Expected accurate presentation save summary: ' + summary)
        conversations.append(conversation)
        saved = json.loads(api(run, 'GET', weekly_path + week))['kpis']
        revision = saved['revision']
        if adapted_set_id is None:
            adapted_set_id = saved['latestPlanSetId']
            if not adapted_set_id or adapted_set_id == set_id:
                raise ValueError('Adaptation must publish a new active set ID')
        adapted_presentation = {'setId': adapted_set_id, 'tracks': tracks}
        persisted = state(run, week)
        historical = json.loads(api(run, 'GET', weekly_path + week + '&setId=' + set_id))['kpis']
        progress = json.loads(api(run, 'GET', progress_path))
        latest_set = next(s for s in saved['sets'] if s['id'] == adapted_set_id)
        longest_target = next(i for i in latest_set['items'] if i['id'] == 'longest-ascent')[
            'tracks'
        ][0]['target']['value']
        if (
            revision == last_revision
            or saved['originalId'] != set_id
            or saved['latestPlanSetId'] != adapted_set_id
            or longest_target != 600
            or saved.get('presentation') != adapted_presentation
            or persisted['presentations'] != [prior_presentation, adapted_presentation]
            or persisted['assessments'] != stored['assessments']
            or persisted['sets'][0] != stored['sets'][0]
            or historical.get('presentation') != prior_presentation
            or historical['sets'][0]['items'][1]['tracks'][0]['target']['value'] != 500
            or progress['weeks'][0] != history['weeks'][0]
            or 'presentation' in progress['latestPlan']
            or 'presentation' in progress['weeks'][1]['kpis']
            or progress['latestPlan']['latestPlanSetId'] != adapted_set_id
            or other_rows() != rows
        ):
            raise ValueError(
                'Adaptation failed to carry forward presentation or keep prior set/Progress intact'
            )
        last_revision = revision
        old_boot = run.boot
        run.stop()
        run.start(run.binary)
        if (
            run.boot == old_boot
            or len(provider.calls) != index * 2
            or json.loads(api(run, 'GET', weekly_path + week))['kpis'] != saved
            or json.loads(api(run, 'GET', weekly_path + week + '&setId=' + set_id))['kpis']
            != historical
            or json.loads(api(run, 'GET', progress_path)) != progress
            or json.loads(api(run, 'GET', weekly_path + previous))['kpis'].get('presentation')
            is not None
        ):
            raise ValueError('Native reopen failed to preserve adapted presentation or History')
        enter_weekly(run)
        presentation_captures(run, captures, view)

    with contextlib.closing(readonly(run.database)) as db:
        for conversation in conversations:
            if db.execute(
                'select role from message where conversation_id=? order by created_at',
                (conversation,),
            ).fetchall() != [('user',), ('assistant',)]:
                raise ValueError('Presentation conversation did not survive reopen exactly once')
    run.command({'type': 'weeklyKpis', 'action': 'previous'})
    wait_kpis(run)
    presentation_captures(run, captures, 'previous')
    receipt.update(
        restartPersistence=True,
        unchangedScoringInputsAndHistory=True,
        priorPresentationImmutable=True,
        carriedForwardAcrossAdaptation=True,
        singleRowSubtitleUpdateAndClear=True,
        reviewedPoints=54.27,
    )


@resources.invocation
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--bundle', required=True)
    parser.add_argument(
        '--presentation',
        action='store_true',
        help='Focused weekly KPI suffix save, reset, reopen and native grid',
    )
    parser.add_argument(
        '--release-record',
        type=Path,
        help='Selected final DMG record; original bundle admission remains required',
    )
    parser.set_defaults(
        task_id='T0319', input_file=None, grant_file=None, provenance_file=None, anchor=None
    )
    args = parser.parse_args()
    if args.presentation:
        args.task_id = 'T0513'
    os.umask(0o077)
    scratch = private_directory(resources.configure(canonical(args.scratch)))
    prepared = prepare(scratch, args, 'ordinary')
    bundle = canonical(args.bundle)
    source = source_identity()
    run = provider = observer = None
    receipt = {
        'scenario': 'preloaded-planning-canonical-recovery-no-save-and-concurrent-edit-native-chat',
        'passed': False,
        'privateInputs': 'none',
        'realServices': 'not exercised; finite authored provider',
        'screenshot': 'N/A for HTTP/tool proof; actual weekly/Progress presentation is separately captured by smoke:weekly-kpis',
        'cleanup': 'Only task-attributed run-copy chats/KPIs; original input unchanged, no primary access/copy-back.',
    }
    with candidate_preparation(REPO, bundle, source, scratch, args.release_record) as (
        bundle,
        verify_current,
        verified,
        inventory,
        release_record,
    ):
        try:
            run = OrdinaryRun(
                scratch,
                prepared.database,
                source,
                bundle,
                inventory,
                verified=verified,
                macos_metadata=bool(release_record),
            )

            def before_start():
                prepared.verify_current()
                verify_current()

            run.before_start = before_start
            receipt['releaseTransport'] = release_record
            receipt.update(
                {
                    'source': source,
                    'artifactInventoryHash': inventory_hash(inventory),
                    'runId': run.id,
                }
            )
            provider = AuthoredProvider(
                weekly_kpis=not args.presentation,
                weekly_presentation=args.presentation,
                scratch=scratch,
            )
            today = datetime.datetime.now(datetime.timezone.utc).date()
            provider.week = (today - datetime.timedelta(days=today.weekday())).isoformat()
            seed_run(run, provider)
            if args.presentation:
                seed_presentation(run, provider.week)
            else:
                seed_auto_measurements(run, provider.week)
                seed_previous_week(run, provider.week)
            observer = Observer(scratch, preparation_locked=True)
            run.observer = observer
            run.start(run.binary)
            if args.presentation:
                receipt['scenario'] = (
                    'authored-weekly-kpi-presentation-carry-forward-patch-clear-reopen'
                )
                receipt['screenshot'] = (
                    'Wide/narrow custom, reset, adapted-updated, cleared-subtitle and History originals; manual inspection required.'
                )
                exercise_presentation(run, provider, receipt)
                if (
                    source_identity() != source
                    or audit(bundle) != inventory
                    or audit(run.bundle) != inventory
                ):
                    raise ValueError('Source/artifact changed')
                receipt['passed'] = True
                return
            conversation, outcomes, expected = exercise(run, provider, receipt)
            exercise_preload_conflict(run, provider, receipt)
            past_conversation, _past_hash = exercise_previous_week(run, provider, receipt)
            redefinition_conversations, redefinition_hash = exercise_redefinition(
                run, provider, receipt
            )
            old_boot = run.boot
            run.stop()
            run.start(run.binary)
            if (
                run.boot == old_boot
                or hashlib.sha256(
                    json.dumps(state(run, provider.week), sort_keys=True).encode()
                ).hexdigest()
                != expected
            ):
                raise ValueError('Actual native restart persistence failed')
            with contextlib.closing(readonly(run.database)) as db:
                history = db.execute(
                    'select role,content from message where conversation_id=? order by created_at',
                    (conversation,),
                ).fetchall()
            if (
                len(history) != 16
                or sum(role == 'assistant' for role, _ in history) != 8
                or history[-1][1] != EXACT_MISSING
            ):
                raise ValueError('Recovery history restart persistence failed')
            previous = previous_week(provider.week)
            if (
                hashlib.sha256(
                    json.dumps(
                        [state(run, previous), measurement(run, previous)], sort_keys=True
                    ).encode()
                ).hexdigest()
                != redefinition_hash
            ):
                raise ValueError('Previous-week redefinition did not survive restart')
            with contextlib.closing(readonly(run.database)) as db:
                past_history = db.execute(
                    'select role from message where conversation_id=? order by created_at',
                    (past_conversation,),
                ).fetchall()
            if past_history != [('user',), ('assistant',)]:
                raise ValueError('Previous-week history restart persistence failed')
            with contextlib.closing(readonly(run.database)) as db:
                for redefinition_conversation in redefinition_conversations:
                    if db.execute(
                        'select role from message where conversation_id=? order by created_at',
                        (redefinition_conversation,),
                    ).fetchall() != [('user',), ('assistant',)]:
                        raise ValueError('Redefinition history restart persistence failed')
            if len(provider.calls) != 26:
                raise ValueError('Restart replayed a provider call')
            if (
                json.loads(api(run, 'GET', '/api/training-plan'))['plan']['contentMarkdown']
                != CONFLICT_EXTERNAL
            ):
                raise ValueError('Conflict-preserved General Plan did not survive restart')
            receipt['exactlyOnceHistoryRestart'] = True
            if (
                source_identity() != source
                or audit(bundle) != inventory
                or audit(run.bundle) != inventory
            ):
                raise ValueError('Source/artifact changed')
            receipt.update(
                {
                    'source': source,
                    'artifactInventoryHash': inventory_hash(inventory),
                    'runId': run.id,
                    'conversation': conversation,
                    'outcomes': outcomes,
                    'calls': provider.calls,
                    'measurements': provider.measurements,
                    'restartPersistence': True,
                    'passed': True,
                }
            )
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
                receipt['calls'] = provider.calls if provider else []
                receipt['shutdownErrors'] = errors
                receipt['passed'] = receipt['passed'] and not errors
                path = scratch / ('kpi-chat-receipt-' + str(uuid.uuid4()) + '.json')
                private_json(path, receipt)
                print(json.dumps({'passed': receipt['passed'], 'receipt': str(path)}))
                if not receipt['passed']:
                    raise RuntimeError(
                        'Authored native KPI chat failed; original evidence retained'
                    )


if __name__ == '__main__':

    def interrupted(_signal, _frame):
        raise KeyboardInterrupt('Owned native KPI chat interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    main()
