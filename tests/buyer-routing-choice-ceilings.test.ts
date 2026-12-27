import assert from 'node:assert/strict';
import { test } from 'node:test';

import { routeScope } from '@gyblos/buyer/session-routing';
import {
  BuyerRoutingError,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
  type BuyerRouteScope,
} from '@gyblos/node/buyer-routing';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { multisellerSession } from './support/multiseller-session';
import { request } from './support/seller-selection-fixture';

const prices = (input: string, output: string): TokenPricesV2 => ({
  inputAtomicPerMtok: input,
  outputAtomicPerMtok: output,
});
const STARTUP = prices('5000000', '5000000');
const LISTED = prices('8000000', '8000000');
const CHOICE: BuyerRouteScope = {
  key: 'deepseek-v4.1-flash-1214',
  priceCeilings: LISTED,
};

async function rig(t: test.TestContext) {
  const source = await multisellerSession();
  let quotes = 0;
  let paid = 0;
  const router = createBuyerRouter<BuyerRouteScope>({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy({}),
    pinnedNodeId: source.a.terms.sellerNodeId,
    priceCeilings: STARTUP,
    unresolved: async () => false,
    reference: async () => undefined,
  });
  const ports: BuyerRoutePorts<string> = {
    select: async () => {
      const quote = await source.offers[0]!.quote(++quotes, { prices: LISTED });
      return { nodeId: quote.offer.nodeId, quote };
    },
    free: async () => assert.fail('priced quote'),
    paid: async () => {
      paid += 1;
      return 'answer';
    },
  };
  t.after(async () => {
    await router.close();
    await source.close();
  });
  return {
    run: (scope?: BuyerRouteScope) =>
      router.execute(ports, new AbortController().signal, scope),
    paid: () => paid,
  };
}

function busy(error: unknown) {
  return (
    error instanceof BuyerRoutingError &&
    error.code === BUYER_ROUTING_CODES.BUSY
  );
}

void test('a confirmed choice ceiling runs its listed price above the startup ceiling', async (t) => {
  const { run, paid } = await rig(t);
  const routed = await run(CHOICE);
  assert.equal(routed.result, 'answer');
  assert.equal(paid(), 1);
});

void test('a choice ceiling binds only the request that carries it', async (t) => {
  const { run, paid } = await rig(t);
  assert.equal((await run(CHOICE)).result, 'answer');
  await assert.rejects(run(), busy);
  assert.equal(paid(), 1);
});

void test('without a choice ceiling the startup ceiling still refuses the listing before sending', async (t) => {
  const { run, paid } = await rig(t);
  await assert.rejects(run({ key: CHOICE.key }), busy);
  assert.equal(paid(), 0);
});

void test('a choice ceiling below the listed price still refuses before sending', async (t) => {
  const { run, paid } = await rig(t);
  await assert.rejects(
    run({ key: CHOICE.key, priceCeilings: prices('1000000', '1000000') }),
    busy,
  );
  assert.equal(paid(), 0);
});

void test('a route scope built for a confirmed choice carries its ceilings to the router', async (t) => {
  const { run, paid } = await rig(t);
  const scope = routeScope(request(), LISTED);
  assert.equal(scope.key, routeScope(request()).key);
  assert.equal((await run(scope)).result, 'answer');
  assert.equal(paid(), 1);
});
