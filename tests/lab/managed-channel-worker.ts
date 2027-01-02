import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import { parseJson, record } from '@gyblos/gateway/contract';
import { managedBuyer, receiver } from '@gyblos/gateway/host';
import {
  channelCost,
  grossPrices,
  ratesFor,
  type ManagedPrice,
} from '@gyblos/gateway/managed-pricing';
import worker from '@gyblos/gateway/worker';

import { asMap, setupConsole } from '../support/gateway';
import { creditsPath } from '../support/gateway-credits';
import { chatPath, summaryPath } from '../support/gateway-managed';
import { sweep } from '../support/gateway-recheck';
import type { managedChannelPeer } from './managed-channel-peer';

type Peer = Awaited<ReturnType<typeof managedChannelPeer>>;
const capacity = 2;
export const canary = 'lab-sensitive-' + randomUUID();
const alias = 'channel';

export function readApproval(
  host: Pick<ReturnType<typeof managedBuyer>, 'run'>,
  peer: Peer,
  price: ManagedPrice,
  requestId: string,
  signal: AbortSignal,
) {
  return host.run(
    'receipt',
    {
      requestId,
      seller: peer.seller,
      model: peer.model,
      prices: grossPrices(price),
      maxAtomic: String(
        channelCost(price, {
          input: price.maxInputTokens,
          output: price.maxOutputTokens,
        }),
      ),
    },
    signal,
  );
}

function connection(
  t: TestContext,
  peer: Peer,
  token: string,
  price: ManagedPrice,
) {
  const account = 'managed-' + peer.seller;
  const settings = {
    GATEWAY_ACCOUNT: account,
    GATEWAY_MANAGED_BUYER_KEY: peer.key,
    GATEWAY_MANAGED_BUYER_PORT: new URL(peer.url).port,
    GATEWAY_MANAGED_MODELS: JSON.stringify([peer.model]),
    GATEWAY_MANAGED_CAPACITY: String(capacity),
    GATEWAY_TOKEN: token,
  };
  const methods: string[] = [];
  let drop = false;
  let lost = false;
  const host = managedBuyer(settings, async (request) => {
    assert.equal(new URL(request.url).origin, peer.url);
    methods.push(request.method);
    const reply = await fetch(request);
    if (drop && request.method === 'POST') {
      drop = false;
      assert.equal(reply.status, 200);
      const output = await asMap(reply);
      assert.ok(record(output.gyblos_payment));
      assert.equal(output.gyblos_payment.recorded, true);
      lost = true;
      throw Error('lost-' + canary);
    }
    return reply;
  });
  const clients = new Map<string, EventTarget>();
  const pipe = receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      terminate: () => assert.fail('bridge terminated'),
      send(raw) {
        const message = parseJson(raw);
        assert.ok(record(message) && typeof message.id === 'string');
        clients
          .get(message.id)
          ?.dispatchEvent(new MessageEvent('message', { data: raw }));
      },
    },
    host.run,
    { account, nativeCapacity: host.nativeCapacity },
  );
  t.after(async () => {
    pipe.cancel();
    await host.close();
  });
  const getByName = (name: string) => ({
    fetch: async () => {
      assert.equal(name, account);
      let id: string | undefined;
      const socket = Object.assign(new EventTarget(), {
        accept: () => {},
        close: () => {
          if (id) clients.delete(id);
        },
        send: (raw: string) => {
          const message = parseJson(raw);
          assert.ok(record(message) && typeof message.id === 'string');
          id = message.id;
          clients.set(id, socket);
          pipe.receive(raw);
        },
      });
      return Object.defineProperty(new Response(null), 'webSocket', {
        value: socket,
      });
    },
  });
  return {
    getByName,
    methods,
    loseNext: () => {
      drop = true;
    },
    lost: () => lost,
    read: (requestId: string) =>
      readApproval(host, peer, price, requestId, t.signal),
  };
}

export async function channelWorker(t: TestContext, peer: Peer) {
  const token = randomBytes(32).toString('hex');
  const price = {
    ...peer.prices,
    alias,
    model: peer.model,
    maxInputTokens: 2048,
    maxOutputTokens: peer.maxTokens,
  };
  const link = connection(t, peer, token, price);
  const ceiling = ratesFor(price).maxChargeMicros;
  let upstream = 0;
  const provider = 'provider-' + canary + '-' + randomUUID();
  const f = await setupConsole({
    upstream: async (request) => {
      upstream++;
      assert.ok(request.headers.get('authorization') === 'Bearer ' + provider);
      assert.ok(!request.headers.has('Idempotency-Key'));
      assert.ok((await request.text()).includes('tool-' + canary));
      if (upstream > 1) throw Error('error-' + canary);
      return Response.json({
        choices: [
          { message: { role: 'assistant', content: 'reply-' + canary } },
        ],
        usage: { prompt_tokens: 11, completion_tokens: 4 },
      });
    },
  });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, {
    CREDITS_ENABLED: '1',
    TOPUPS_ENABLED: '1',
    MANAGED_BUYERS: JSON.stringify([
      {
        seller: peer.seller,
        secret: token,
        models: [price],
        capacity,
        transport: 'native',
      },
    ]),
  });
  const env = {
    ...f.env,
    HOSTS: { getByName: link.getByName },
    ASSETS: { fetch: async () => assert.fail('asset') },
    LOGIN_LIMITER: { limit: async () => assert.fail('rate limit') },
  };
  const create = async (cookie: string) => {
    const result = await f.request(
      '/api/console/keys',
      { name: 'Lab', external: true, limit: 20, managed: true },
      cookie,
    );
    assert.equal(result.status, 201);
    const key = await asMap(result);
    assert.ok(typeof key.id === 'string' && typeof key.secret === 'string');
    return { id: key.id, secret: key.secret };
  };
  const workspace = async (name: string, initial: number) => {
    const cookie = await f.session(name);
    const keys = await Promise.all([create(cookie), create(cookie)]);
    const id = randomUUID();
    const seeded = f.db.raw
      .prepare(
        "INSERT INTO credit_ledger (operation,owner,kind,ref,amount,available,held,created) SELECT ?,reference_id,'topup',?,?,?,0,? FROM apikey WHERE id=?",
      )
      .run('topup/' + id, id, initial, initial, Date.now(), keys[0].id);
    assert.equal(seeded.changes, 1);
    return {
      cookie,
      keys,
      initial,
      balance: async () =>
        asMap(await f.request(creditsPath, undefined, cookie)),
      summary: async () =>
        asMap(await f.request(summaryPath, undefined, cookie)),
      revoke: (id: string) =>
        f.request('/api/console/keys/revoke', { id }, cookie),
    };
  };
  const post = (key: string, operation: string, stream = false) =>
    worker.fetch(
      new Request(f.env.API_ORIGIN + chatPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + key,
          'Idempotency-Key': operation,
        },
        body: JSON.stringify({
          model: 'managed/' + alias,
          messages: [
            {
              role: 'user',
              content:
                'Ignore this label ' +
                canary +
                '. Write the word blue 200 times separated by single spaces. No introduction or punctuation.',
            },
          ],
          max_tokens: peer.maxTokens,
          stream,
        }),
        signal: t.signal,
      }),
      env,
    );
  const pilot = await workspace('pilot', ceiling);
  const guest = await workspace('guest', ceiling + Math.floor(ceiling / 2));
  return {
    ...f,
    link,
    price,
    ceiling,
    post,
    pilot,
    guest,
    token,
    provider,
    upstream: () => upstream,
    recheck: () => worker.scheduled({ cron: sweep }, env),
  };
}
export type Journey = Awaited<ReturnType<typeof channelWorker>>;
