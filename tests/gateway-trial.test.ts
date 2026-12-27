import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { buyerIdentity, sponsored } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { BUYER_AUTH_ROUTES as R } from '@gyblos/protocol/buyer-auth';

import { asMap } from './support/gateway';

void test('the browser only sees the published campaign, claim is explicit and an interrupted reply never strands credit on this buyer', async (t) => {
  const before = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = await mkdtemp(join(tmpdir(), 'gateway-trial-'));
  t.after(() => {
    if (before) process.env.GYBLOS_HOME = before;
    else delete process.env.GYBLOS_HOME;
  });
  const node = await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  await signInAcceptanceBuyer();
  const profile = buyerProfile(process.env, node, BUYER_AUTH_KEYS);
  const calls: string[] = [];
  const list = async () => [
    {
      id: 'example',
      node: 'a'.repeat(64),
      variant: null,
      quantization: null,
      priceCeilings: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '2' },
      trial: true,
    },
  ];
  let terms: unknown = {
    status: 'eligible',
    valueUsdMicros: 1,
    grantTtlDays: 2,
  };
  const request = async (route: string) => {
    calls.push(route);
    if (route === R.CREDIT_CLAIM) {
      terms = {
        status: 'granted',
        grant: 'sensitive-canary',
        valueUsdMicros: 9900000,
        expiresAt: Date.now() + 360000,
      };
      throw Error('interrupted_response');
    }
    assert.equal(route, R.CREDIT_STATUS);
    return terms;
  };
  const offer = sponsored(profile, request, '42', true, list);
  const signal = new AbortController().signal;
  const initial = await asMap(await offer.describe(false, signal));
  assert.equal(initial.state, 'unavailable');
  assert.equal(await offer.active(signal), false);
  assert.equal(calls.includes(R.CREDIT_CLAIM), false);
  terms = { status: 'eligible', valueUsdMicros: 10000000, grantTtlDays: 30 };
  const eligible = await asMap(await offer.describe(false, signal));
  assert.equal(eligible.state, 'eligible');
  assert.equal(calls.includes(R.CREDIT_CLAIM), false);
  assert.equal(
    (await asMap(await offer.describe(true, signal))).state,
    'unavailable',
  );
  assert.equal(await offer.active(signal), true);
  assert.equal((await profile.read())?.useUsdc, false);
  const details = await asMap(await offer.describe(false, signal));
  assert.equal(details.state, 'granted');
  assert.equal(details.remaining, 9900000);
  assert.equal(JSON.stringify(details).includes('sensitive-canary'), false);
  assert.equal(calls.filter((item) => item === R.CREDIT_CLAIM).length, 1);
  const failing = sponsored(
    {
      ...profile,
      read: async () => {
        throw Error('temporary_read');
      },
    },
    request,
    '42',
    true,
    list,
  );
  assert.equal(await failing.access(), 503);
  assert.equal(await offer.access(), 200);
  assert.equal(
    await sponsored(profile, request, '8', true, list).access(),
    401,
  );
  terms = {
    status: 'granted',
    grant: 'sensitive-canary',
    valueUsdMicros: 0,
    expiresAt: Date.now() + 10000,
  };
  assert.equal(await offer.active(signal), false);
});
