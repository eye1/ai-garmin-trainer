"""Before-use authored provider and diagnostics-record contracts; no native launch."""

import http.client
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
import title_memory_smoke as smoke


def body(model, payload):
    return {'model': model, 'messages': [{'role': 'user', 'content': json.dumps(payload)}]}


class TitleMemorySmokeTests(unittest.TestCase):
    def test_classification_is_closed_to_the_authored_routes(self):
        self.assertEqual(smoke.classify({'model': smoke.MODEL, 'messages': []}), 'chat')
        self.assertEqual(
            smoke.classify(body(smoke.MEMORY_MODEL, {'firstPrompt': smoke.PROMPT})), 'title'
        )
        self.assertEqual(
            smoke.classify(body(smoke.MEMORY_MODEL, {'newSources': [{'user': 'x'}]})), 'summary'
        )
        for invalid in [
            body(smoke.MEMORY_MODEL, {'firstPrompt': 'private'}),
            body(smoke.MEMORY_MODEL, {'other': 1}),
            body('other', {'firstPrompt': smoke.PROMPT}),
            {**body(smoke.MEMORY_MODEL, {'firstPrompt': smoke.PROMPT}), 'stream': True},
        ]:
            with self.assertRaises(ValueError):
                smoke.classify(invalid)

    def test_fixed_failure_budget_then_success(self):
        self.assertEqual([smoke.provider_reply('title', n)[0] for n in range(3)], [503, 503, 200])
        self.assertEqual(
            [smoke.provider_reply('summary', n)[0] for n in range(6)], [503] * 5 + [200]
        )
        self.assertEqual(
            json.loads(smoke.provider_reply('summary', 5)[1]['content']),
            {'summary': smoke.SUMMARY, 'exclude': []},
        )

    def test_loopback_serves_503_then_authored_title(self):
        provider = smoke.FailingProvider()
        try:
            statuses = []
            for _ in range(3):
                client = http.client.HTTPConnection(
                    '127.0.0.1', provider.server.server_address[1], timeout=2
                )
                client.request(
                    'POST',
                    '/v1/chat/completions',
                    json.dumps(body(smoke.MEMORY_MODEL, {'firstPrompt': smoke.PROMPT})),
                    {'Content-Type': 'application/json'},
                )
                reply = client.getresponse()
                statuses.append(reply.status)
                reply.read()
                client.close()
            self.assertEqual(statuses, [503, 503, 200])
            self.assertEqual(provider.count('title'), 3)
        finally:
            provider.stop()

    def test_fast_forward_refuses_live_or_unscheduled_state(self):
        with self.assertRaisesRegex(ValueError, 'Stopped'):
            smoke.fast_forward(SimpleNamespace(child=object(), database=Path('/x'), root=Path('/')))

    def record(self, purpose, attempt, outcome, **extra):
        return {
            'at': '2026-12-02T00:00:00.000Z',
            'purpose': purpose,
            'stage': 'upstream_request',
            'category': 'http_503',
            'status': 503,
            'provider': 'ollama',
            'modelId': smoke.MEMORY_MODEL,
            'attempt': attempt,
            'outcome': outcome,
            **extra,
        }

    def write(self, records, mode=0o600):
        self.addCleanup(os.umask, os.umask(0o077))
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        diagnostics = root / 'app-data/diagnostics'
        diagnostics.mkdir(parents=True, mode=0o700)
        path = diagnostics / 'provider-failures.jsonl'
        path.write_text(''.join(json.dumps(r) + '\n' for r in records))
        path.chmod(mode)
        return SimpleNamespace(root=root)

    def expected(self):
        return [
            self.record('title', 1, 'retry_scheduled'),
            self.record('title', 2, 'excerpt_kept'),
            *[self.record('summary', n, 'retry_scheduled') for n in (1, 2, 3, 4, 5)],
        ]

    def test_failure_records_require_exact_private_allowlisted_lines(self):
        self.assertEqual(
            smoke.failure_records(self.write(self.expected()))['records'][-1],
            ('summary', 5, 'retry_scheduled'),
        )
        with self.assertRaisesRegex(ValueError, 'owner-private'):
            smoke.failure_records(self.write(self.expected(), 0o644))
        leaked = self.expected()
        leaked[0]['detail'] = 'x'
        with self.assertRaisesRegex(ValueError, 'allowlist'):
            smoke.failure_records(self.write(leaked))
        prompt = self.expected()
        prompt[0]['modelId'] = smoke.PROMPT
        with self.assertRaisesRegex(ValueError, 'leaked'):
            smoke.failure_records(self.write(prompt))
        with self.assertRaisesRegex(ValueError, 'do not match'):
            smoke.failure_records(self.write(self.expected()[:-1]))
        interleaved = self.expected()
        interleaved.insert(2, interleaved.pop(1))
        interleaved.insert(1, interleaved.pop(2))
        self.assertEqual(len(smoke.failure_records(self.write(interleaved))['records']), 7)
        parked = self.expected()
        parked[-1]['outcome'] = 'parked'
        with self.assertRaisesRegex(ValueError, 'do not match'):
            smoke.failure_records(self.write(parked))
        swapped = self.expected()
        swapped[2], swapped[3] = swapped[3], swapped[2]
        with self.assertRaisesRegex(ValueError, 'do not match'):
            smoke.failure_records(self.write(swapped))


if __name__ == '__main__':
    unittest.main()
