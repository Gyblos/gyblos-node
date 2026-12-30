import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import { dispatchFrame } from '@gyblos/gateway/broker';
import { parseJson, record } from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';

import { asMap, type setupConsole } from './gateway';
import { paidInput, summaryPath } from './gateway-managed';
import { merchantFlow } from './gateway-merchant-flow';

type Console = Awaited<ReturnType<typeof setupConsole>>;
type Flow = Awaited<ReturnType<typeof merchantFlow>>;
export function connections(
  flow: Pick<Flow, 'settings' | 'service'>,
  admit?: () => Promise<void>,
) {
  const commands: string[] = [];
  const cancelled = new Set<string>();
  const receipts: string[] = [];
  function getByName(name: string) {
    assert.equal(name, 'managed-' + flow.settings.sellerNodeId);
    return {
      fetch: async () => {
        const socket = new EventTarget();
        const stop = new AbortController();
        let request: string | undefined;
        function send(raw: string) {
          const data = parseJson(raw);
          assert.ok(record(data) && typeof data.id === 'string');
          if (data.type === 'cancel') {
            assert.ok(request);
            cancelled.add(request);
            stop.abort();
            return;
          }
          const { command, body } = data;
          assert.ok(command === 'chat' || command === 'receipt');
          assert.ok(record(body) && typeof body.requestId === 'string');
          request = body.requestId;
          if (command === 'receipt') receipts.push(request);
          commands.push(command);
          void dispatchFrame(
            data.id,
            async () => {
              if (command === 'chat' && admit) await admit();
              return flow.service().operator.run(command, body, stop.signal);
            },
            (event) => {
              socket.dispatchEvent(
                new MessageEvent('message', { data: JSON.stringify(event) }),
              );
            },
          );
        }
        Object.assign(socket, { send, accept: () => {}, close: () => {} });
        return Object.defineProperty(new Response(null), 'webSocket', {
          value: socket,
        });
      },
    };
  }
  return { commands, cancelled, receipts, HOSTS: { getByName } };
}
export async function proveCheckout(
  t: TestContext,
  f: Console,
  cookie: string,
  credits: () => Promise<Record<string, unknown>>,
) {
  const flow = await merchantFlow(t, { actualHttp: true });
  const {
    capacity,
    model,
    inputAtomicPerMtok,
    outputAtomicPerMtok,
    maxInputTokens,
    maxOutputTokens,
  } = flow.terms;
  const { commands, HOSTS } = connections(flow);
  const bindings = {
    ...f.env,
    HOSTS,
    MANAGED_BUYERS: JSON.stringify([
      {
        seller: flow.settings.sellerNodeId,
        secret: randomBytes(32).toString('hex'),
        transport: 'https',
        capacity,
        models: [
          {
            alias: 'first',
            model,
            inputAtomicPerMtok,
            outputAtomicPerMtok,
            maxInputTokens,
            maxOutputTokens,
          },
        ],
      },
    ]),
    ASSETS: { fetch: async () => assert.fail('asset') },
    LOGIN_LIMITER: { limit: async () => assert.fail('login') },
  };
  assert.deepEqual(flow.rig.calls, []);
  const { secret } = await asMap(
    await f.request(
      '/api/console/keys',
      { name: 'Funded', limit: 10, managed: true, external: false },
      cookie,
    ),
  );
  assert.ok(typeof secret === 'string');
  const ask = () =>
    worker.fetch(
      new Request(bindings.API_ORIGIN + '/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + secret,
          'content-type': 'application/json',
          'idempotency-key': 'unique-test',
        },
        body: JSON.stringify({ ...paidInput, max_tokens: maxOutputTokens }),
      }),
      bindings,
    );
  flow.behavior.lostAck = true;
  const pending = await ask();
  assert.equal(pending.status, 502);
  const id = pending.headers.get('x-request-id');
  assert.ok(id);
  assert.equal((await credits()).heldMicros, 911);
  assert.deepEqual(flow.calls, [id]);
  flow.behavior.lostAck = false;
  await flow.restart();
  f.db.raw.prepare('UPDATE managed_calls SET review=0 WHERE id=?').run(id);
  const sweep = () => worker.scheduled({ cron: '*/2 * * * *' }, bindings);
  await Promise.all([sweep(), sweep()]);
  await sweep();
  assert.deepEqual(commands, ['chat', 'receipt']);
  assert.equal((await credits()).heldMicros, 0);
  assert.equal((await credits()).availableMicros, 5_009_917);
  assert.equal((await ask()).status, 409);
  assert.deepEqual(flow.calls, [id]);
  const summary = await asMap(await f.request(summaryPath, undefined, cookie));
  assert.ok(Array.isArray(summary.recent));
  const original = summary.recent.filter(record).find((row) => row.id === id);
  assert.equal(original?.costMicros, 83);
  assert.equal(original?.output, 128);
  assert.notEqual(original?.status, 'ok');
  const settled = await flow.service().operator.closeChannel();
  assert.equal(settled.chargedAtomic, '82');
  assert.equal(settled.refundedAtomic, '999918');
  assert.deepEqual(flow.rig.calls, ['deposit', 'refund']);
}
