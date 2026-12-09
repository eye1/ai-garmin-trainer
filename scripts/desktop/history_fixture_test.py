import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request
from history_fixture import (
    CALL_LIMIT,
    ENDPOINTS,
    SYNTHETIC_KEY,
    TOKEN_PATH,
    TRIMMED_ACTIVITY_ID,
    Fixture,
    activity_ids,
    data_start,
    fit_file,
    summary_row,
    zipped,
)


class AuthoredPersonalApiFixture(unittest.TestCase):
    def setUp(self):
        latency = patch('history_fixture.LATENCY_SECONDS', 0)
        latency.start()
        self.addCleanup(latency.stop)
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.capability = 'a' * 64
        self.fixture = Fixture(self.root, self.capability, poll_interval=0.01).start()
        self.origin = f'http://127.0.0.1:{self.fixture.port}'

    def tearDown(self):
        self.fixture.stop()
        self.temporary.cleanup()

    def request(self, method, path, headers=None, capability=None):
        request = urllib.request.Request(
            self.origin + path,
            method=method,
            data=b'' if method == 'POST' else None,
            headers={
                'x-trainer-fixture': self.capability if capability is None else capability,
                **(headers or {}),
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def token(self):
        status, body = self.request(
            'POST', TOKEN_PATH, {'Authorization': 'ApiKey ' + SYNTHETIC_KEY}
        )
        self.assertEqual(status, 200)
        return body.decode()

    def test_requires_owned_root_and_closed_capability(self):
        for capability in ('', 'A' * 64, 'a' * 63):
            with self.assertRaises(ValueError):
                Fixture(self.root, capability)
        loose = self.root / 'loose'
        loose.mkdir(mode=0o755)
        with self.assertRaises(ValueError):
            Fixture(loose, self.capability)
        status, _ = self.request(
            'GET', '/userprofile-service/userprofile/settings', capability='b' * 64
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.fixture.counts(), {})

    def test_token_exchange_accepts_only_the_authored_key_and_bearer_reads(self):
        status, _ = self.request('POST', TOKEN_PATH, {'Authorization': 'ApiKey other-key'})
        self.assertEqual(status, 401)
        bearer = self.token()
        self.assertRegex(bearer, r'^[A-Za-z0-9._~+/=-]{16,}$')
        status, _ = self.request('GET', '/userprofile-service/userprofile/settings')
        self.assertEqual(status, 401)
        status, body = self.request(
            'GET',
            '/userprofile-service/userprofile/settings',
            {'Authorization': 'Bearer ' + bearer},
        )
        self.assertEqual(status, 200)
        self.assertIn('availableTrainingDays', json.loads(body))
        counts = self.fixture.counts()
        self.assertTrue(set(counts) <= ENDPOINTS)
        self.assertEqual(counts['profile-settings'], 1)

    def test_closed_presets_and_unknown_paths(self):
        bearer = {'Authorization': 'Bearer ' + self.token()}
        with self.assertRaises(ValueError):
            self.fixture.set_preset('arbitrary')
        self.fixture.set_preset('rejected-key')
        status, _ = self.request('POST', TOKEN_PATH, {'Authorization': 'ApiKey ' + SYNTHETIC_KEY})
        self.assertEqual(status, 401)
        self.fixture.set_preset('rate-limited')
        status, _ = self.request('GET', '/usersummary-service/v2/dailysummaries', bearer)
        self.assertEqual(status, 429)
        self.fixture.set_preset('known')
        status, _ = self.request('GET', '/unknown-service/anything', bearer)
        self.assertEqual(status, 400)

    def test_daily_coverage_is_whole_days_except_today_and_bounded_ranges(self):
        from datetime import datetime, timedelta, timezone

        today = datetime.now(timezone.utc).date()
        yesterday = summary_row((today - timedelta(days=1)).isoformat(), 'known')
        self.assertEqual(yesterday['wellnessChronology']['totalDurationInMillis'], 86400000)
        current = summary_row(today.isoformat(), 'known')
        self.assertLess(current['wellnessChronology']['totalDurationInMillis'], 86400000)
        before = summary_row((today - timedelta(days=400)).isoformat(), 'known')
        self.assertFalse(before['includesWellnessData'])
        bearer = {'Authorization': 'Bearer ' + self.token()}
        status, _ = self.request(
            'GET',
            '/usersummary-service/v2/dailysummaries?startDate=2020-01-01&endDate=2026-01-01',
            bearer,
        )
        self.assertEqual(status, 400)

    def test_summary_endpoint_omits_only_days_before_the_authored_start(self):
        from datetime import date, timedelta

        boundary = date.fromisoformat(data_start())
        end = boundary + timedelta(days=20)
        start = end - timedelta(days=363)
        headers = {'Authorization': 'Bearer ' + self.token()}
        status, body = self.request(
            'GET',
            f'/usersummary-service/v2/dailysummaries?startDate={start}&endDate={end}',
            headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            [row['calendarDate'] for row in json.loads(body)['data']],
            [(boundary + timedelta(days=i)).isoformat() for i in range(21)],
        )
        self.assertEqual(self.fixture.discovery_windows(), ((start.isoformat(), end.isoformat()),))

    def test_activity_files_are_authored_zip_fit_with_session_zones(self):
        archive = zipped(fit_file(1))
        self.assertEqual(archive[:4], b'PK\x03\x04')
        self.assertIn(b'.FIT', fit_file(1)[:16])
        ids = [garmin_id for garmin_id, _day, _sport in activity_ids('known')]
        self.assertEqual(len(ids), 3)
        self.assertEqual(len(activity_ids('new-activity')), 4)
        bearer = {'Authorization': 'Bearer ' + self.token()}
        status, body = self.request('GET', f'/download-service/files/activity/{ids[0]}', bearer)
        self.assertEqual((status, body[:4]), (200, b'PK\x03\x04'))
        status, _ = self.request('GET', '/download-service/files/activity/999', bearer)
        self.assertEqual(status, 404)

    def test_trimmed_walk_is_opt_in_with_distinct_wall_and_timer_time(self):
        _, day, _ = activity_ids('trimmed-activity')[0]
        headers = {'Authorization': 'Bearer ' + self.token()}
        query = {
            'startDate': day.isoformat(),
            'endDate': day.isoformat(),
            'start': '0',
            'limit': '100',
        }
        _, (status, body, _) = self.fixture.route(
            'GET',
            '/activitylist-service/activities/search/activities',
            query,
            headers,
            'trimmed-activity',
        )
        self.assertEqual(status, 200)
        [row] = json.loads(body)
        self.assertEqual(
            (row['activityId'], row['elapsedDuration'], row['duration']),
            (int(TRIMMED_ACTIVITY_ID), 60, 45),
        )
        summary_endpoint, (summary_status, _, _) = self.fixture.route(
            'GET',
            '/activity-service/activity/' + TRIMMED_ACTIVITY_ID,
            {},
            headers,
            'trimmed-activity',
        )
        self.assertEqual((summary_endpoint, summary_status), ('trimmed-activity-summary', 200))
        for preset, expected in [('known', 404), ('new-activity', 404), ('trimmed-activity', 200)]:
            _, (status, _, _) = self.fixture.route(
                'GET',
                '/download-service/files/activity/' + TRIMMED_ACTIVITY_ID,
                {},
                headers,
                preset,
            )
            self.assertEqual(status, expected)

    def test_preexisting_authored_summaries_have_bounded_baseline_files_not_listed_history(
        self,
    ):
        from history_fixture import AUTHORED_SUMMARY_IDS

        bearer = {'Authorization': 'Bearer ' + self.token()}
        self.assertEqual(len(AUTHORED_SUMMARY_IDS), 14)
        self.assertFalse(AUTHORED_SUMMARY_IDS & {row[0] for row in activity_ids('known')})
        for identity in AUTHORED_SUMMARY_IDS:
            endpoint, (status, body, _) = self.fixture.route(
                'GET', '/download-service/files/activity/' + identity, {}, bearer, 'known'
            )
            self.assertEqual((endpoint, status, body[:4]), ('activity-file', 200, b'PK\x03\x04'))
        for prefix in ('/activity-service/activity/', '/download-service/files/activity/'):
            self.assertEqual(
                self.fixture.route('GET', prefix + 'synthetic-private', {}, bearer, 'known')[1][0],
                404,
            )
            self.assertEqual(
                self.fixture.route('GET', prefix + 'synthetic-run', {}, {}, 'known')[1][0], 401
            )

    def test_vo2_is_sparse_dated_walking_and_range_bounded(self):
        from datetime import datetime, timedelta, timezone

        today = datetime.now(timezone.utc).date()
        bearer = {'Authorization': 'Bearer ' + self.token()}
        start = (today - timedelta(days=89)).isoformat()
        status, body = self.request(
            'GET', f'/metrics-service/metrics/maxmet/daily/{start}/{today.isoformat()}', bearer
        )
        self.assertEqual(status, 200)
        rows = json.loads(body)
        self.assertTrue(1 <= len(rows) <= 4)
        self.assertTrue(all(row['cycling'] is None for row in rows))
        self.assertEqual({row['generic']['sport'] for row in rows}, {'WALKING'})
        self.assertEqual(self.fixture.counts()['vo2-max'], 1)

    def test_weigh_ins_are_authored_and_range_bounded(self):
        from datetime import datetime, timedelta, timezone

        today = datetime.now(timezone.utc).date()
        bearer = {'Authorization': 'Bearer ' + self.token()}
        start, end = (today - timedelta(days=30)).isoformat(), today.isoformat()
        status, body = self.request('GET', f'/weight-service/weight/range/{start}/{end}', bearer)
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(body)['dailyWeightSummaries']), 3)
        status, body = self.request('GET', f'/weight-service/weight/all/{end}/{end}', bearer)
        self.assertEqual(json.loads(body), [])

    def test_request_budget_is_finite(self):
        self.fixture.total = CALL_LIMIT
        status, _ = self.request('POST', TOKEN_PATH, {'Authorization': 'ApiKey ' + SYNTHETIC_KEY})
        self.assertEqual(status, 503)


if __name__ == '__main__':
    unittest.main()
