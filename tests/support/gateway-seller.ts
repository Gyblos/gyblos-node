import assert from 'node:assert/strict';
import type test from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { createSellerControlService } from '@gyblos/node/control';
import { prepareSellerFreeExecution } from '@gyblos/node/free-execution';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import { createSellerRecords } from '@gyblos/node/public-records';
import { nodeKeySigner } from '@gyblos/node/roles';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { verifiedBuyerAccessExpiry } from '@gyblos/protocol/buyer-auth';
import {
  CONTROL_ALPN,
  CONTROL_METERING_MODES,
  FREE_EXECUTION,
  FREE_STREAM,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';
import type { Signer } from '@gyblos/protocol/signing';

import {
  claimGrant,
  config as testCreditConfig,
  fixture as testCredits,
  type CreditsFixture,
} from './free-credits-fixture';
import { remaining } from './free-credits-usage-helpers';
import { freeSellerFixture } from './free-seller';
import { endpoint } from './native-fixture';

export type NativeSeller = Awaited<ReturnType<typeof nativeSeller>>;
export const prices = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '2000000',
};
function campaign(address: string, sign: Signer) {
  const node = publicAddressFromHex(address);
  const defaults = testCreditConfig();
  const credit = testCredits({
    config: { ...defaults, designatedSellers: defaults.models.map(() => node) },
  });
  const send: typeof fetch = async (url, init) => {
    const input: unknown = JSON.parse(String(init?.body));
    const reply = await credit.post(new URL(String(url)).pathname, input);
    return Response.json(reply.body, { status: reply.status });
  };
  const welcome = {
    seller: {
      origin: 'https://credits.invalid',
      nodes: [{ node: address, id: WELCOME_NODES[0].id }],
      sign,
      send,
    },
    prices,
  };
  return { credit, welcome };
}
export async function trialOnBuyer(
  t: test.TestContext,
  seller: NativeSeller,
  credit: CreditsFixture,
  buyer: string,
) {
  const previous = WELCOME_NODES[0];
  Object.defineProperty(WELCOME_NODES, 0, {
    value: { ...previous, node: seller.address.id().toString() },
    configurable: true,
  });
  t.after(() => {
    Object.defineProperty(WELCOME_NODES, 0, {
      value: previous,
      configurable: true,
    });
    credit.sqlite.raw.close();
  });
  const grant = await claimGrant(
    credit,
    {
      address: publicAddressFromHex(buyer),
      signer: await nodeKeySigner(P2P_ROLES.BUYER),
    },
    42,
  );
  const profile = buyerProfile(process.env, buyer, BUYER_AUTH_KEYS);
  const saved = await profile.read();
  assert.ok(saved?.session);
  await profile.setWelcomeMode(
    saved.session.refreshToken,
    false,
    new AbortController().signal,
    saved.useUsdc,
  );
  return {
    grant,
    status: 'granted',
    valueUsdMicros: remaining(credit),
    expiresAt: Date.now() + 360000,
  };
}
export async function nativeSeller(open = false, trial = false) {
  const fixture = await freeSellerFixture();
  const source = fixture.source;
  const { now, seller, signer, records } = await announce(fixture, open, trial);
  const sponsor = trial ? campaign(source.catalog.nodeId, signer) : undefined;
  let proofs = 0;
  const service = createSellerControlService({
    verifyBuyerAccess: async (token, peer, at) => {
      const expiry = await verifiedBuyerAccessExpiry(
        token,
        peer,
        BUYER_AUTH_KEYS,
        at,
      );
      if (expiry) proofs++;
      return expiry;
    },
    context: source.context,
    ownerSigner: source.ownerSigner,
    nodeSigner: signer,
    records,
  });
  const server = serveSellerTransport(
    seller,
    {
      control: service,
      free: prepareSellerFreeExecution({
        ...fixture.options,
        welcome: sponsor?.welcome,
        engine: {
          ...fixture.options.engine,
          async generate(input) {
            const answer = await fixture.options.engine.generate(input);
            await input.onText?.(answer.text);
            return answer;
          },
          capabilities: () => fixture.options.capabilities,
        },
        nodeId: seller.id().toString(),
        catalog: records.current(),
        now: Date.now,
        ledger: new FreeSellerLedger(now - 1, sellerLimits().maxFreeBuyers),
      }),
    },
    { relayOnly: false, limits: sellerLimits() },
  );
  const config = staticPolicy(source, seller.addr().directAddresses());
  return {
    config,
    server,
    fixture,
    address: seller.addr(),
    records,
    proofs: () => proofs,
    credit: sponsor?.credit,
  };
}

function staticPolicy(
  source: Awaited<ReturnType<typeof freeSellerFixture>>['source'],
  directAddresses: string[],
) {
  const {
    buyer: _buyer,
    buyerNodeId: _nodeId,
    catalogDigest: _digest,
    ...request
  } = source.request.params;
  const config: BuyerSelectionConfig = {
    request: {
      ...request,
      maxTokens: 10,
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      lowestReasoning: null,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [source.catalog.dataPolicy.retention],
    },
    sellers: [
      {
        owner: source.catalog.owner,
        nodeId: source.catalog.nodeId,
        relayUrl: null,
        directAddresses,
      },
    ],
  };

  return config;
}

async function announce(
  fixture: Awaited<ReturnType<typeof freeSellerFixture>>,
  open: boolean,
  trial: boolean,
) {
  const source = fixture.source;
  const now = Date.now();
  source.context.now = Date.now;
  fixture.options.now = Date.now;
  source.setReadiness({ observedAt: now, validUntil: now + 20000 });
  const seller = await endpoint();

  seller.setAlpns(
    [CONTROL_ALPN, FREE_EXECUTION.alpn, FREE_STREAM.alpn].map((value) => [
      ...Buffer.from(value),
    ]),
  );
  if (open)
    for (const item of source.catalog.models) {
      item.pricing.network = MAINNET;
      item.pricing.asset = MAINNET_USDC;
    }
  if (trial) {
    const id = WELCOME_NODES[0].id;
    source.request.params.selection.modelId = id;
    source.request.params.selection.quantization = null;
    fixture.options.offer.modelId = id;
    source.context.models[0]!.meteringMode = CONTROL_METERING_MODES.DECLARED;
    for (const item of source.catalog.models) {
      item.modelId = id;
      item.quantization = null;
      Object.assign(item.pricing, prices);
    }
  }
  source.catalog.nodeId = seller.id().toString();
  source.catalog.issuedAt = now;
  source.catalog.expiresAt = now + 60000;
  source.context.nodeId = source.catalog.nodeId;
  source.context.endpoint = {
    relayUrl: null,
    directAddresses: seller.addr().directAddresses(),
  };
  source.context.relayOnly = false;
  const signer = async (bytes: Uint8Array<ArrayBuffer>) =>
    Uint8Array.from(
      seller
        .secretKey()
        .sign([...bytes])
        .toBytes(),
    );
  source.context.catalog = await signPublicV2(source.catalog, signer);
  let sequence = source.catalog.sequence;
  const records = await createSellerRecords({
    template: () => source.catalog,
    signer,
    now: source.context.now,
    validUntil: () => source.context.readiness().validUntil,
    sequence: {
      next: async (minimum = 0) => {
        sequence = Math.max(sequence, minimum) + 1;
        return sequence;
      },
    },
  });
  source.context.catalog = records.current();

  return { now, seller, signer, records };
}
