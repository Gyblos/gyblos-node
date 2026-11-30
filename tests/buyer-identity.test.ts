// Identity admission regressions use synthetic control/index peers and injected independent evidence.
// No registry RPC or payment execution is reachable from these cases.
import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';

void test('registry selection config opts in without turning existing manual identities into registry proof', async () => {
  const run = await discoveryRun();
  try {
    const legacy = parseBuyerSelectionConfig(run.config);
    assert.equal(legacy.identity, undefined);
    const configured = parseBuyerSelectionConfig({
      ...run.config,
      identity: { rpcUrl: 'http://127.0.0.1:1234' },
      sellers: run.config.sellers.map((seller) => ({
        ...seller,
        manualTrust: true,
      })),
    });
    assert.equal(configured.identity?.rpcUrl, 'http://127.0.0.1:1234');
    assert.equal(configured.sellers[0]!.manualTrust, true);
    for (const rpcUrl of [
      'http://rpc.example',
      'https://user:secret@rpc.example',
      'https://rpc.example/?token=secret',
      'https://rpc.example/#secret',
    ])
      assert.throws(
        () =>
          parseBuyerSelectionConfig({ ...run.config, identity: { rpcUrl } }),
        { code: BUYER_SELECTION_CODES.INVALID },
      );
    assert.throws(
      () =>
        parseBuyerSelectionConfig({
          ...run.config,
          identity: { rpcUrl: 'https://rpc.example', unknown: true },
        }),
      { code: BUYER_SELECTION_CODES.INVALID },
    );
  } finally {
    await run.wire.close();
  }
});
void test('revoked discovery identity cannot reuse a live replay row when the index omits that seller', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    await home.state.observe(run.known);
    let verified = 0;
    const result = await discoverBuyerSellers(run.config, home.state, {
      fetch: async () => discoveryResponse([]),
      now: run.context.now,
      verifyIdentity: async () => {
        verified++;
        return false;
      },
    });
    assert.equal(verified, 1);
    assert.equal(result.sellers.length, 0);
    assert.equal(
      home.state.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('independent identity denial happens before any control connection', async () => {
  const run = await discoveryRun();
  try {
    let connected = 0;
    const result = await selectVerifiedBuyerQuote(run.config, {
      ...run.dependencies,
      verifyIdentity: async () => false,
      connect: async () => {
        connected++;
        return run.client;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(connected, 0);
    assert.equal(run.wire.queries, 2);
  } finally {
    await run.wire.close();
  }
});
void test('identity changed during quoting cannot return an admitted winner', async () => {
  const run = await discoveryRun();
  try {
    let checks = 0;
    const result = await selectVerifiedBuyerQuote(run.config, {
      ...run.dependencies,
      verifyIdentity: async () => ++checks === 1,
    });
    assert.equal(checks, 2);
    assert.equal(result.ok, false);
    assert.equal(run.wire.queries, 5);
  } finally {
    await run.wire.close();
  }
});
void test('a quote expiring during the final identity lookup cannot return an accepted winner', async () => {
  const run = await discoveryRun();
  try {
    let checks = 0;
    const result = await selectVerifiedBuyerQuote(run.config, {
      ...run.dependencies,
      verifyIdentity: async () => {
        if (++checks === 2) run.setNow(run.context.now() + 60000);
        return true;
      },
    });
    assert.equal(checks, 2);
    assert.equal(result.ok, false);
  } finally {
    await run.wire.close();
  }
});

void test('configured seller identities verify concurrently rather than in series', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    const configured = run.config.sellers[0];
    assert.ok(configured);
    const sellers = [0, 1, 2].map((index) => ({
      ...configured,
      nodeId: `${configured.nodeId.slice(0, -2)}0${index}`,
    }));
    let inFlight = 0;
    let mostInFlight = 0;
    let verified = 0;
    await discoverBuyerSellers({ ...run.config, sellers }, home.state, {
      fetch: async () => discoveryResponse([]),
      now: run.context.now,
      verifyIdentity: async () => {
        verified += 1;
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 50));
        inFlight -= 1;
        return true;
      },
    });
    assert.equal(verified, 3);
    assert.equal(mostInFlight, 3);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
