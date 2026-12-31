import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { record } from '@gyblos/gateway/contract';

import { sampleChat } from '../support/gateway';
import { sharedSlot } from '../support/gateway-open';
import { account, connect, object } from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';

type Owner = Awaited<ReturnType<typeof account>>;

async function until(check: () => Promise<boolean>, reason: string) {
  const end = Date.now() + 7000;
  while (!(await check())) {
    assert.ok(Date.now() < end, reason);
    await delay(25);
  }
}

function stream(signal: AbortSignal, finish: (fn: () => void) => void) {
  const body = new ReadableStream({
    start(out) {
      const send = (text: string) =>
        out.enqueue(new TextEncoder().encode('data: ' + text + '\n\n'));
      send('{"choices":[{"delta":{"content":"ready"}}]}');
      const close = () => out.close();
      signal.addEventListener('abort', close, { once: true });
      finish(() => {
        signal.removeEventListener('abort', close);
        send(
          '{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}',
        );
        send('[DONE]');
        out.close();
      });
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function begin(user: Owner) {
  const res = await user.ask({ ...sampleChat, stream: true });
  assert.equal(res.status, 200);
  const id = res.headers.get('x-request-id');
  const reader = res.body?.getReader();
  assert.ok(id && reader);
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /ready/);
  return {
    id,
    cancel: () => reader.cancel(),
    async read() {
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      assert.match(text, /data: \[DONE\]/);
    },
  };
}

async function confirmed(user: Owner, id: string, status: 'cancelled' | 'ok') {
  const summary = await object(await user.call('summary'));
  assert.ok(Array.isArray(summary.recent));
  const row = summary.recent.filter(record).find((entry) => entry.id === id);
  if (row?.status !== status) return false;
  assert.equal(row.keyId, user.keyId);
  assert.equal(row.funding, 'free');
  assert.equal(row.heldMicros, 0);
  if (status === 'ok') {
    assert.equal(row.input, 7);
    assert.equal(row.output, 3);
  }
  return true;
}

void test(
  'two private workerd buyers isolate a client disconnect and reuse the cancelled slot first',
  { timeout: 120000 },
  async () => {
    await using resources = new AsyncDisposableStack();
    const root = resources.use(
      await mkdtempDisposable(join(tmpdir(), 'gateway-two-buyers-')),
    );
    const slots = [sharedSlot(), sharedSlot('free-b')];
    const { edge, github } = await startWorker(root.path, {
      invitees: [213, 318],
      slots,
    });
    resources.defer(() => edge.dispose());
    await migrate(edge, 'gateway', 'DB');
    const runs: { slot: string; signal: AbortSignal; finish: () => void }[] =
      [];
    for (const slot of slots) {
      const host = await connect(edge, slot, async (command, _body, signal) => {
        if (command === 'models')
          return Response.json({
            models: [{ id: sampleChat.model, trial: false }],
          });
        assert.equal(command, 'chat');
        return stream(signal, (finish) =>
          runs.push({ slot: slot.id, signal, finish }),
        );
      });
      resources.defer(() => host.close());
    }
    const a = await account(edge, github, 213, false, '213');
    const b = await account(edge, github, 318, false, '318');
    const left = await begin(a);
    const right = await begin(b);
    assert.equal(runs.length, 2);
    const [first, second] = runs;
    assert.ok(first && second);
    assert.notEqual(first.slot, second.slot);
    assert.notEqual(left.id, right.id);
    const list = await object(await a.models());
    assert.ok(list.shared && list.connected && list.loginRequired === false);
    const denied = await a.ask(sampleChat);
    assert.equal(denied.status, 429);
    await denied.body?.cancel();
    assert.equal(runs.length, 2);
    await left.cancel();
    await until(
      async () => first.signal.aborted,
      'the first buyer never received cancellation',
    );
    await until(
      () => confirmed(a, left.id, 'cancelled'),
      'the cancelled Activity row did not finalize',
    );
    assert.equal(second.signal.aborted, false);
    const next = await begin(a);
    const third = runs[2];
    assert.ok(third);
    assert.equal(third.slot, first.slot);
    assert.equal(new Set([left.id, right.id, next.id]).size, 3);
    third.finish();
    await next.read();
    assert.equal(second.signal.aborted, false);
    second.finish();
    await right.read();
    await until(
      () => confirmed(b, right.id, 'ok'),
      'the second request did not finish',
    );
    await until(
      () => confirmed(a, next.id, 'ok'),
      'the replacement did not finish',
    );
    const db = await edge.getD1Database('DB');
    for (const table of ['credit_ledger', 'credit_orders', 'managed_calls'])
      assert.equal(
        await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'),
        0,
      );
    assert.equal(runs.length, 3);
    for (const user of [a, b]) {
      await object(await user.call('keys/revoke', { id: user.keyId }));
      assert.equal((await user.models()).status, 401);
    }
    github.check();
  },
);
