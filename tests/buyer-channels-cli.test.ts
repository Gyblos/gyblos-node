import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { saveBuyerSettingsFile } from './support/buyer-config';
import { multisellerLoopback } from './support/multiseller-session';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    deps: {
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    },
  };
}

void test('gyblos buyer channels on a home with no channels prints an empty listing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-buyer-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await saveBuyerSettingsFile({ GYBLOS_HOME: home });
  const text = capture();
  const code = await channelsMain([], {
    ...text.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.equal(code, undefined);
  assert.deepEqual(text.err, []);
  assert.equal(text.out.join(''), 'No payment channels.\n');
  const json = capture();
  await channelsMain(['--json'], {
    ...json.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.deepEqual(JSON.parse(json.out.join('')), {
    ok: true,
    version: 1,
    data: { channels: [] },
  });
});

void test('gyblos buyer channels refuses unknown arguments with its usage', async () => {
  const text = capture();
  const code = await channelsMain(['--seller', 'x'], text.deps);
  assert.equal(code, 1);
  assert.deepEqual(text.out, []);
  assert.equal(
    text.err.join(''),
    'Usage: gyblos buyer channels [--json]\n       gyblos buyer channels close <seller id prefix> [--yes] [--json]\n',
  );
});

void test('gyblos buyer channels lists an open channel while the pool and channel locks are held, and after', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  await buyer.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    new AbortController().signal,
  );
  await buyer.close();
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const sellerNodeId = f.a.terms.sellerNodeId;
  const locks = [
    await acquireProcessLock(f.paths.lock),
    await acquireProcessLock(batchPoolChannelPaths(f.paths, sellerNodeId).lock),
  ];
  const held = capture();
  const code = await channelsMain(['--json'], {
    ...held.deps,
    environment,
    now: f.a.now,
  });
  assert.equal(code, 0);
  assert.deepEqual(held.err, []);
  const { channels } = JSON.parse(held.out.join('')).data;
  assert.equal(channels.length, 1);
  assert.equal(channels[0].sellerNodeId, sellerNodeId);
  assert.equal(channels[0].seller, f.a.terms.owner);
  assert.equal(channels[0].state, BUYER_CHANNEL_STATES.OPEN);
  assert.equal(channels[0].depositAtomic, f.a.terms.depositAtomic);
  assert.equal(
    BigInt(channels[0].returnsAtomic),
    BigInt(channels[0].depositAtomic) - BigInt(channels[0].usedAtomic),
  );
  for (const lock of locks) await lock.release();
  const stopped = capture();
  await channelsMain([], { ...stopped.deps, environment, now: f.a.now });
  const listing = stopped.out.join('');
  assert.match(listing, new RegExp(sellerNodeId.slice(0, 8)));
  assert.match(listing, /\bopen\b/);
  assert.match(
    listing,
    new RegExp(new Date(f.a.terms.expiresAt).toISOString()),
  );
});
