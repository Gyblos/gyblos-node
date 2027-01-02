import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { record } from '@gyblos/gateway/contract';

import { batchDeferred } from '../support/batch-deferred';
import { sampleChat } from '../support/gateway';
import { sharedSlot } from '../support/gateway-open';
import {
  account,
  connect,
  githubSession,
  keyedAccount,
  object,
  openChat,
  trackTrialKey,
} from './gateway-workerd-client';
import { api, migrate, startWorker } from './gateway-workerd-runtime';

type Owner = Awaited<ReturnType<typeof account>>;

async function until(check: () => Promise<boolean>, reason: string) {
  const end = Date.now() + 7000;
  while (!(await check())) {
    assert.ok(Date.now() < end, reason);
    await delay(25);
  }
}

function stream(
  signal: AbortSignal,
  finish: (fn: () => void) => void,
  silent = false,
) {
  const body = new ReadableStream({
    start(out) {
      const send = (text: string) =>
        out.enqueue(new TextEncoder().encode('data: ' + text + '\n\n'));
      if (!silent) send('{"choices":[{"delta":{"content":"ready"}}]}');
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

async function begin(
  socket: URL,
  user: Owner,
  disposables: AsyncDisposableStack,
  silent = false,
) {
  const res = await openChat(socket, user, disposables, sampleChat).response;
  assert.ok(res);
  assert.equal(res.statusCode, 200);
  const id = res.headers['x-request-id'];
  assert.ok(typeof id === 'string' && id);
  res.setEncoding('utf8');
  const body = res.iterator({ destroyOnReturn: false });
  const first = await body.next();
  assert.match(String(first.value), silent ? /^: keep-alive\n\n/ : /ready/);
  return {
    id,
    cancel() {
      res.destroy();
    },
    async expectKeepAlive() {
      const comment = await body.next();
      assert.match(String(comment.value), /^: keep-alive\n\n/);
    },
    async read() {
      let text = '';
      for await (const value of body) text += String(value);
      assert.equal(text.match(/data: \[DONE\]/g)?.length, 1);
      assert.equal(text.match(/^data:/gm)?.length, 2);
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
  } else {
    assert.equal(row.input, null);
    assert.equal(row.output, null);
  }
  return true;
}

async function owners(
  edge: Parameters<typeof account>[0],
  github: Parameters<typeof account>[1],
  single: boolean,
  resources: AsyncDisposableStack,
) {
  const track = (user: Owner) => trackTrialKey(resources, user);
  if (!single)
    return [
      track(await account(edge, github, 213, false, '213')),
      track(await account(edge, github, 318, false, '318')),
    ] as const;
  const session = await githubSession(edge, github, 213);
  assert.ok(session);
  return [
    track(await keyedAccount(edge, session, '213', false)),
    track(await keyedAccount(edge, session, '213', false)),
  ] as const;
}

void test(
  'a stopped private pool trial revokes only its own keys even during setup',
  { timeout: 60000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    t.after(() => resources.disposeAsync());
    const root = resources.use(
      await mkdtempDisposable(join(tmpdir(), 'gateway-trial-keys-')),
    );
    const slot = sharedSlot();
    const { edge, github } = await startWorker(root.path, {
      invitees: [213],
      slots: [slot],
    });
    resources.defer(() => edge.dispose());
    await migrate(edge, 'gateway', 'DB');
    const host = await connect(edge, slot, async (command) => {
      assert.equal(command, 'models');
      return Response.json({
        models: [{ id: sampleChat.model, trial: false }],
      });
    });
    resources.defer(() => host.close());
    const prior = trackTrialKey(
      resources,
      await account(edge, github, 213, false, '213'),
    );
    const trial: Owner[] = [];
    const stopped = new Error('trial cancelled');
    await assert.rejects(
      async () => {
        await using keys = new AsyncDisposableStack();
        trial.push(...(await owners(edge, github, true, keys)));
        for (const user of trial) await object(await user.models());
        throw stopped;
      },
      (error) => error === stopped,
    );
    assert.equal(trial.length, 2);
    for (const user of trial) assert.equal((await user.models()).status, 401);
    await assert.rejects(async () => {
      await using keys = new AsyncDisposableStack();
      await owners(edge, github, false, keys);
    }, assert.AssertionError);
    const db = await edge.getD1Database('DB');
    assert.deepEqual(
      await db
        .prepare(
          'SELECT COUNT(*) AS issued, SUM(p.revoked IS NOT NULL AND k.enabled=0) AS revoked, SUM(p.external+p.managed) AS extra FROM key_policy p JOIN apikey k ON k.id=p.id',
        )
        .first(),
      { issued: 4, revoked: 3, extra: 0 },
    );
    await object(await prior.models());
    github.check();
  },
);

for (const single of [false, true])
  void test(
    'two private workerd buyers isolate a disconnect and reuse the cancelled slot first with ' +
      (single ? 'two keys in one workspace' : 'two workspaces'),
    { timeout: 120000 },
    async (t) => {
      await using resources = new AsyncDisposableStack();
      t.after(() => resources.disposeAsync());
      const root = resources.use(
        await mkdtempDisposable(join(tmpdir(), 'gateway-two-buyers-')),
      );
      const slots = [sharedSlot(), sharedSlot('free-b')];
      const { edge, github } = await startWorker(root.path, {
        invitees: single ? [213] : [213, 318],
        slots,
      });
      resources.defer(() => edge.dispose());
      await migrate(edge, 'gateway', 'DB');
      const runs: { slot: string; signal: AbortSignal; finish: () => void }[] =
        [];
      for (const slot of slots) {
        const host = await connect(
          edge,
          slot,
          async (command, _body, signal) => {
            if (command === 'models')
              return Response.json({
                models: [{ id: sampleChat.model, trial: false }],
              });
            assert.equal(command, 'chat');
            return stream(
              signal,
              (finish) => runs.push({ slot: slot.id, signal, finish }),
              single && !runs.length,
            );
          },
        );
        resources.defer(() => host.close());
      }
      const [a, b] = await owners(edge, github, single, resources);
      assert.notEqual(a.keyId, b.keyId);
      const socket = await edge.unsafeGetDirectURL();
      const left = await begin(socket, a, resources, single);
      const right = await begin(socket, b, resources);
      assert.equal(runs.length, 2);
      const [first, second] = runs;
      assert.ok(first && second);
      assert.notEqual(first.slot, second.slot);
      assert.notEqual(left.id, right.id);
      const list = await object(await a.models());
      assert.ok(list.shared && list.connected && list.loginRequired === false);
      const denied = await a.ask(sampleChat);
      assert.equal(denied.status, 429);
      const refusedId = denied.headers.get('x-request-id');
      if (single) assert.equal(refusedId, null);
      else assert.ok(refusedId);
      await denied.body?.cancel();
      assert.equal(runs.length, 2);
      left.cancel();
      await until(
        async () => first.signal.aborted,
        'the first buyer never received cancellation',
      );
      await until(
        () => confirmed(a, left.id, 'cancelled'),
        'the cancelled Activity row did not finalize',
      );
      assert.equal(second.signal.aborted, false);
      const next = await begin(socket, a, resources);
      const third = runs[2];
      assert.ok(third);
      assert.equal(third.slot, first.slot);
      assert.equal(new Set([left.id, right.id, next.id]).size, 3);
      third.finish();
      await next.read();
      assert.equal(second.signal.aborted, false);
      await right.expectKeepAlive();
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
      const expected = single ? 3 : 4;
      await until(
        async () =>
          (await db
            .prepare(
              'SELECT COUNT(*) AS n FROM inference_timings t JOIN requests r ON t.id=r.id WHERE t.finalized=1 AND t.outcome=r.status',
            )
            .first('n')) === expected,
        'each admitted request must have one finalized timing',
      );
      assert.equal(
        await db.prepare('SELECT COUNT(*) AS n FROM requests').first('n'),
        expected,
      );
      const refusal = await db
        .prepare('SELECT status,code FROM requests WHERE id=?')
        .bind(refusedId)
        .first();
      assert.deepEqual(refusal, single ? null : { status: 'error', code: 429 });
      if (single) {
        const timing = await db
          .prepare(
            'SELECT r.first_token, t.first_output, t.first_text FROM requests r JOIN inference_timings t ON r.id=t.id WHERE r.id=?',
          )
          .bind(left.id)
          .first();
        assert.deepEqual(timing, {
          first_token: null,
          first_output: null,
          first_text: null,
        });
      }
      for (const owner of [a, b]) {
        const { byKey } = await object(await owner.call('summary'));
        assert.ok(Array.isArray(byKey));
        assert.equal(byKey.length, single ? 2 : 1);
        const row = byKey
          .filter(record)
          .find((item) => item.keyId === owner.keyId);
        assert.equal(row?.total, owner === b ? 1 : expected - 1);
        assert.equal(row.success, 1);
        assert.equal(row.metered, 1);
        assert.equal(row.input, 7);
        assert.equal(row.output, 3);
      }
      for (const table of ['credit_ledger', 'credit_orders', 'managed_calls'])
        assert.equal(
          await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'),
          0,
        );
      assert.equal(runs.length, 3);
      github.check();
    },
  );

for (const reset of [true, false])
  void test(
    'early client disconnect finalizes unmetered Activity on ' +
      (reset
        ? 'TCP reset before headers'
        : 'a local client close before the buyer responds'),
    { timeout: 60000 },
    async (t) => {
      await using resources = new AsyncDisposableStack();
      t.after(() => resources.disposeAsync());
      const root = resources.use(
        await mkdtempDisposable(join(tmpdir(), 'gateway-slow-headers-')),
      );
      const slot = sharedSlot();
      const { edge, github } = await startWorker(root.path, {
        invitees: [213],
        slots: [slot],
      });
      resources.defer(() => edge.dispose());
      await migrate(edge, 'gateway', 'DB');
      const started: AbortSignal[] = [];
      const headers = batchDeferred<void>();
      const host = await connect(edge, slot, async (command, _body, signal) => {
        assert.equal(command, 'chat');
        started.push(signal);
        signal.addEventListener('abort', () => headers.resolve(), {
          once: true,
        });
        await headers.promise;
        if (signal.aborted) return new Response(null, { status: 503 });
        return stream(signal, () => {});
      });
      resources.defer(() => host.close());
      const owner = trackTrialKey(
        resources,
        await account(edge, github, 213, false, '213'),
      );
      const { client, response } = openChat(
        await edge.unsafeGetDirectURL(),
        owner,
        resources,
        sampleChat,
      );
      await until(async () => started.length === 1, 'dispatch did not start');
      const db = await edge.getD1Database('DB');
      const id = await db
        .prepare('SELECT id FROM requests WHERE key_id=?')
        .bind(owner.keyId)
        .first('id');
      assert.ok(typeof id === 'string');
      assert.ok(client.socket);
      if (reset) client.socket.resetAndDestroy();
      else client.destroy();
      assert.equal(await response, undefined);
      if (!reset) headers.resolve();
      await until(
        async () => started[0]?.aborted === true,
        'a disconnected client left the buyer running after disconnection became observable',
      );
      await until(
        () => confirmed(owner, id, 'cancelled'),
        'pre-header cancellation left Activity running',
      );
      assert.equal(started.length, 1);
      github.check();
    },
  );
