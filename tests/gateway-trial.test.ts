import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CREDIT_DEFAULTS } from '@gyblos/free-credits/constants';
import { buyerIdentity, sponsored } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { BUYER_AUTH_ROUTES as R } from '@gyblos/protocol/buyer-auth';

import { asMap } from './support/gateway';

const campaign = {
  status: 'eligible',
  valueUsdMicros: CREDIT_DEFAULTS.grantValueUsdMicros,
  grantTtlDays: CREDIT_DEFAULTS.grantTtlDays,
};
async function fixture(t: TestContext) {
  const before = process.env.GYBLOS_HOME;
  const directory = await mkdtemp(join(tmpdir(), 'gateway-trial-'));
  process.env.GYBLOS_HOME = directory;
  t.after(async () => {
    if (before) process.env.GYBLOS_HOME = before;
    else delete process.env.GYBLOS_HOME;
    await rm(directory, { recursive: true, force: true });
  });
  const node = await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  await signInAcceptanceBuyer();
  const profile = buyerProfile(process.env, node, BUYER_AUTH_KEYS);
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
  return { profile, list, signal: new AbortController().signal };
}

void test('the browser only sees the published campaign, claim is explicit and an interrupted reply never strands credit on this buyer', async (t) => {
  const { profile, list, signal } = await fixture(t);
  const calls: string[] = [];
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
        valueUsdMicros: 4_900_000,
        expiresAt: Date.now() + 360000,
      };
      throw Error('interrupted_response');
    }
    assert.equal(route, R.CREDIT_STATUS);
    return terms;
  };
  const offer = sponsored(profile, request, '42', true, list);
  const initial = await asMap(await offer.describe(false, signal));
  assert.equal(initial.state, 'unavailable');
  assert.equal(await offer.active(signal), false);
  assert.equal(calls.includes(R.CREDIT_CLAIM), false);
  terms = { ...campaign, valueUsdMicros: 10_000_000 };
  assert.equal(
    (await asMap(await offer.describe(true, signal))).state,
    'unavailable',
  );
  assert.equal(calls.includes(R.CREDIT_CLAIM), false);
  terms = campaign;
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
  assert.equal(details.remaining, 4_900_000);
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

void test('a definitive campaign refusal restores the previous funding choice', async (t) => {
  const { profile, list, signal } = await fixture(t);
  const offer = sponsored(
    profile,
    async (route) => (route === R.CREDIT_CLAIM ? { status: 'full' } : campaign),
    '42',
    true,
    list,
  );
  assert.equal((await asMap(await offer.describe(true, signal))).state, 'full');
  assert.equal((await profile.read())?.useUsdc, undefined);
  const session = (await profile.read())?.session;
  assert.ok(session);
  await profile.setWelcomeMode(session.refreshToken, false, signal, undefined);
  await profile.setWelcomeMode(session.refreshToken, true, signal, false);
  assert.equal((await asMap(await offer.describe(true, signal))).state, 'full');
  assert.equal((await profile.read())?.useUsdc, true);
});

void test('an existing higher balance stays available without a second claim', async (t) => {
  const { profile, list, signal } = await fixture(t);
  const calls: string[] = [];
  const offer = sponsored(
    profile,
    async (route) => {
      calls.push(route);
      return {
        status: 'granted',
        valueUsdMicros: 9_900_000,
        expiresAt: Date.now() + 360000,
      };
    },
    '42',
    true,
    list,
  );
  const existing = await asMap(await offer.describe(true, signal));
  assert.equal(existing.remaining, 9_900_000);
  assert.equal(existing.existing, true);
  assert.equal(await offer.active(signal), true);
  assert.equal(calls.includes(R.CREDIT_CLAIM), false);
});

void test('a signed-out buyer cannot claim after an eligible preview', async (t) => {
  const { profile, list, signal } = await fixture(t);
  const session = (await profile.read())?.session;
  assert.ok(session);
  await profile.setWelcomeMode(session.refreshToken, false, signal, undefined);
  const calls: string[] = [];
  const offer = sponsored(
    profile,
    async (route) => {
      calls.push(route);
      if (route === R.CREDIT_STATUS) await profile.suspend();
      return campaign;
    },
    '42',
    true,
    list,
  );
  await assert.rejects(offer.describe(true, signal));
  assert.deepEqual(calls, [R.CREDIT_STATUS]);
});
