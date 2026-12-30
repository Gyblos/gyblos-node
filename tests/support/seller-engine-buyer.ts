import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { connectBuyerControl } from '@gyblos/buyer/control';
import { sellerAddress } from '@gyblos/buyer/free-selection';
import type { StaticControlSeller } from '@gyblos/buyer/selection-config';
import { buyerTransport } from '@gyblos/config/network';
import { createHttpsBuyer, routeBuyerPeers } from '@gyblos/node/peer';
import { peerIdentity } from '@gyblos/node/roles';

import { HTTPS_TEST_ORIGIN, type loopbackDial } from './https-peer';
import { endpoint as native } from './native-fixture';

export async function connectFreeBuyer(
  t: TestContext,
  seller: StaticControlSeller,
  dial?: ReturnType<typeof loopbackDial>,
  irohOffline = false,
) {
  const secret = [...randomBytes(32)];
  const attempts = { iroh: 0, https: 0 };
  const https = createHttpsBuyer(
    await peerIdentity(secret),
    (origin, options) => {
      assert.equal(origin, HTTPS_TEST_ORIGIN);
      assert.ok(dial);
      attempts.https++;
      return dial(origin, options);
    },
  );
  const endpoint = routeBuyerPeers(buyerTransport({}), https, async () => {
    attempts.iroh++;
    if (irohOffline) throw new Error('Synthetic Iroh outage before dialing');
    return native(secret);
  });
  t.after(() => endpoint.close());
  const { address } = await generateKeyPairSigner();
  const remote = sellerAddress(seller, false);
  const control = await connectBuyerControl(endpoint, remote, {
    ...seller,
    relayAllowed: () => false,
    now: Date.now,
  });
  t.after(() => control.close());
  const verifyRoute = () => {
    const httpsOnly = seller.httpsOrigin !== undefined && !seller.irohAvailable;
    assert.equal(attempts.iroh, httpsOnly ? 0 : 1);
    assert.equal(attempts.https > 0, httpsOnly || irohOffline);
  };
  return { endpoint, remote, control, address, verifyRoute };
}
