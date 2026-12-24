"""Exercise the shared Trainer channel past WKWebView's HTTP/1.1 connection limit."""

import argparse
import json
import os
import time
from threading import Event

from open_demo import REPO, canonical, open_demo, ready_trainer
from chat_smoke import api
from run_scene import SceneRenderer, create_output, exclusive_output

OVERLAY = REPO / 'demo-fixtures/overlays/examples/parallel-chat-smoke.json'
SLOTS = range(1, 9)
CAPTURES = tuple(
    f'parallel-{state}-{width}.png'
    for width in ('wide', 'narrow')
    for state in ('expanded', 'collapsed')
)


def until(check, label):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.1)
    raise TimeoutError(label)


def exercise(run, replay, done, gates, captures):
    renderer = SceneRenderer(run, replay, done)

    def ui(operation, **fields):
        return renderer.send('parallel-chat', operation=operation, **fields)['ready']

    def backend(method, path, body=None):
        return json.loads(api(run, method, path, body))

    def shoot(label):
        source = renderer.snapshot()
        with source.open('rb') as image, create_output(captures, f'{run.id}-{label}.png') as output:
            output.write(image.read())

    expected = backend('GET', '/api/cross-chat-summary?view=content')['expected']
    backend(
        'POST', '/api/cross-chat-summary', {'version': 2, 'action': 'disable', 'expected': expected}
    )
    idle = backend('POST', '/api/conversations', {'title': 'Parallel idle chat'})['conversation'][
        'id'
    ]
    chats = {}
    for slot in range(1, 8):
        chats[slot] = backend('POST', '/api/conversations', {'title': f'Parallel chat {slot}'})[
            'conversation'
        ]['id']
    run.stop()
    run.start(run.binary)
    ready_trainer(run, present=False)
    ui('expand')

    def send(slot):
        renderer.send('chat-text', text=f'Parallel question {slot}')
        renderer.send('chat-submit')
        until(
            lambda: any(
                entry['turn'] == f'parallel-{slot}' and entry['outcome'] == 'served'
                for entry in replay.replay.log
            ),
            f'Authored slot {slot} reached its provider hold',
        )

    for slot in range(1, 8):
        ui('select', slot=slot)
        send(slot)
    until(lambda: ui('held'), 'Seven simultaneously answering conversations in WKWebView')
    backend('DELETE', f'/api/conversations/{idle}')
    run.command({'type': 'click', 'target': 'Sync'})
    run.wait(lambda value: value['view'] == 'Sync', 'Opened Sync while seven chats answered')
    renderer.navigate('trainer')
    ui('expand')
    ui('new')

    def new_selection():
        selected = backend('GET', '/api/conversations/selection')['conversationId']
        return selected if selected and selected not in [idle, *chats.values()] else None

    chats[8] = until(new_selection, 'New chat persisted an independent selection')
    send(8)
    until(lambda: ui('held'), 'Still answering after deleting the idle chat and opening Sync')
    ui('select', slot=7)
    until(
        lambda: any(
            row['id'] == chats[8]
            and row['title'] == 'Parallel question 8'
            and not row['titlePending']
            for row in backend('GET', '/api/conversations')['conversations']
        ),
        'Background title settled before the answer was released',
    )
    ui('cancel')
    until(lambda: ui('cancelled'), 'Only the selected chat was cancelled and Retry is visible')
    gates[1].set()
    until(lambda: ui('mixed'), 'Unread reply in one row while the other chats still answer')
    shoot('parallel-expanded-wide')
    ui('collapse')
    until(lambda: ui('collapsed-unread'), 'Collapsed history has its unread indicator')
    shoot('parallel-collapsed-wide')
    run.command({'type': 'setViewport', 'preset': 'narrow'})
    shoot('parallel-collapsed-narrow')
    ui('expand')
    until(lambda: ui('mixed'), 'Answering and unread rows in narrow history')
    shoot('parallel-expanded-narrow')
    ui('select', slot=1)
    ui('collapse')
    if ui('collapsed-unread'):
        raise ValueError('Opening the finished chat did not clear its unread dot')
    for gate in gates.values():
        gate.set()
    for slot, chat_id in chats.items():

        def answered():
            messages = backend('GET', f'/api/conversations/{chat_id}')['messages']
            answers = [m['content'] for m in messages if m['role'] == 'assistant']
            if slot == 7:
                if answers:
                    raise ValueError('Cancelled chat persisted an answer')
                return any(m['role'] == 'user' for m in messages)
            if answers and answers != [f'Parallel answer {slot}.']:
                raise ValueError('Crossed or duplicate answer')
            return bool(answers)

        until(answered, f'Authored chat {slot} persisted its expected transcript')
    print(
        json.dumps(
            {
                'scenario': 'parallel-chat',
                'answersStarted': 8,
                'answersSaved': 7,
                'cancelled': 1,
                'captures': 4,
                'run': run.id,
                'source': run.driver_source,
                'artifact': run.artifact,
            }
        ),
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--bundle', required=True)
    args = parser.parse_args()
    scratch = canonical(args.scratch)
    captures = canonical(scratch / 'evidence' / 'screenshots')
    if captures.parent.parent != scratch or not captures.is_dir():
        raise ValueError('A task-owned evidence/screenshots directory is required')
    os.umask(0o077)
    gates = {slot: Event() for slot in SLOTS}

    def hold(seconds):
        if seconds in gates and not gates[seconds].wait(120):
            raise TimeoutError('Authored provider hold expired')

    def emit(line):
        if json.loads(line).get('closed'):
            print('Owned launch and loopback provider settled.', flush=True)

    def scene(run, replay, done):
        with exclusive_output(captures, [f'{run.id}-{name}' for name in CAPTURES]) as output:
            exercise(run, replay, done, gates, output)

    try:
        open_demo(
            scratch,
            args.bundle,
            'outbeat-demo',
            scene=scene,
            present=False,
            overlays=[OVERLAY],
            replay_sleep=hold,
            emit=emit,
        )
    finally:
        for gate in gates.values():
            gate.set()


if __name__ == '__main__':
    main()
