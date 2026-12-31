import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import type { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { createSellerControlService } from '@gyblos/node/control';
import { prepareSellerFreeExecution } from '@gyblos/node/free-execution';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { createPromotionBudget } from '@gyblos/node/free-offers';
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
import type { Engine } from '@gyblos/protocol/engine';
import { signPublicV2 } from '@gyblos/protocol/public-v2';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';
import type { Signer } from '@gyblos/protocol/signing';

import {
  claimGrant,
  config as testCreditConfig,
  fixture as testCredits,
  type CreditsFixture,
} from './free-credits-fixture';
import { BUDGET, remaining } from './free-credits-usage-helpers';
import { freeSellerFixture } from './free-seller';
import type { promotionIssuer } from './gateway-promotion-issuer';
import { endpoint } from './native-fixture';

export async function temporaryBuyer(t: test.TestContext) {
  const original = {
    GYBLOS_HOME: process.env.GYBLOS_HOME,
    GYBLOS_LAB_HOME: process.env.GYBLOS_LAB_HOME,
    GYBLOS_CONFIG: process.env.GYBLOS_CONFIG,
  };
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gateway-native-'));
  process.env.GYBLOS_HOME = join(root, 'user');
  process.env.GYBLOS_LAB_HOME = join(root, 'lab');
  delete process.env.GYBLOS_CONFIG;
  let buyer: Awaited<ReturnType<typeof startFreeBuyer>> | undefined;
  t.after(async () => {
    try {
      await buyer?.close();
    } finally {
      for (const name of [
        'GYBLOS_HOME',
        'GYBLOS_LAB_HOME',
        'GYBLOS_CONFIG',
      ] as const) {
        const value = original[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(root, { force: true, recursive: true });
    }
  });
  return (host: Awaited<ReturnType<typeof startFreeBuyer>>) => {
    buyer = host;
  };
}

export type NativeSeller = Awaited<ReturnType<typeof nativeSeller>>;
const readinessMs = 20000;
export async function nativeListing(seller: NativeSeller) {
  const now = Date.now();
  seller.fixture.source.setReadiness({
    observedAt: now,
    validUntil: now + readinessMs,
  });
  return {
    catalog: await seller.records.refresh(),
    presence: await seller.records.presence(),
  };
}
export const prices = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '2000000',
};
function campaign(
  address: string,
  sign: Signer,
  cachedInputAtomicPerMtok?: string,
  issuer?: ReturnType<typeof promotionIssuer>,
) {
  const node = publicAddressFromHex(address);
  const defaults = testCreditConfig();
  const credit =
    issuer?.credit ??
    testCredits({
      config: {
        ...defaults,
        designatedSellers: defaults.models.map(() => node),
      },
    });
  const send: typeof fetch = async (url, init) => {
    if (issuer) return issuer.fetch(new Request(url, init));
    const input: unknown = JSON.parse(String(init?.body));
    const reply = await credit.post(new URL(String(url)).pathname, input);
    return Response.json(reply.body, { status: reply.status });
  };
  const welcome = {
    promotionBudgetUsdMicros: defaults.grantValueUsdMicros,
    seller: {
      origin: 'https://credits.invalid',
      grantKey: credit.terms.grantPublicKey,
      reserveBudget: createPromotionBudget(process.env, Date.now, () => {}),
      nodes: [{ node: address, id: WELCOME_NODES[0].id }],
      sign,
      send,
    },
    prices: { ...prices, cachedInputAtomicPerMtok },
  };
  return { credit, welcome };
}
export async function trialOnBuyer(
  t: test.TestContext,
  seller: NativeSeller,
  credit: CreditsFixture,
  buyer: string,
  delegated = false,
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
    delegated ? 912 : 42,
  );
  if (!delegated) {
    const profile = buyerProfile(process.env, buyer, BUYER_AUTH_KEYS);
    const saved = await profile.read();
    assert.ok(saved?.session);
    await profile.setWelcomeMode(
      saved.session.refreshToken,
      false,
      new AbortController().signal,
      saved.useUsdc,
    );
  }
  return {
    grant,
    status: 'granted',
    valueUsdMicros: remaining(credit),
    expiresAt: Date.now() + 360000,
  };
}
export function checkTrialCharge(credit: CreditsFixture, discount: boolean) {
  const [reservation] = credit.dump('credit_reservations');
  assert.ok(reservation);
  assert.equal(reservation.state, 'reported');
  assert.equal(
    reservation.cached_input_usd_micros_per_million,
    discount ? 0 : Number(prices.inputAtomicPerMtok),
  );
  assert.equal(reservation.actual_usd_micros, discount ? 5 : 8);
  assert.equal(remaining(credit), BUDGET - (discount ? 5 : 8));
}
export async function nativeSeller(
  open = false,
  trial = false,
  discount = false,
  local?: {
    engine: Engine;
    issuer?: ReturnType<typeof promotionIssuer>;
    identity?: number[];
    capacity?: number;
  },
) {
  const cachedInputAtomicPerMtok = discount ? '0' : undefined;
  const fixture = local
    ? await freeSellerFixture(
        { dailyTokenCap: 200000, perBuyerCap: 50000 },
        { meter: DECLARED_METER },
      )
    : await freeSellerFixture();
  const source = fixture.source;
  const { now, seller, signer, records } = await announce(
    fixture,
    open,
    trial,
    local?.identity,
  );
  const sponsor = trial
    ? campaign(
        source.catalog.nodeId,
        signer,
        cachedInputAtomicPerMtok,
        local?.issuer,
      )
    : undefined;
  if (trial || local) {
    const model = source.context.models[0]!;
    model.meteringMode = CONTROL_METERING_MODES.DECLARED;
    model.cacheUsage = true;
    model.cachedInputAtomicPerMtok = cachedInputAtomicPerMtok;
  }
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
  const maxConcurrentRequests = local?.capacity ?? 1;
  const limits = sellerLimits({ maxConcurrentRequests: local?.capacity });
  const server = serveSellerTransport(
    seller,
    {
      control: service,
      free: prepareSellerFreeExecution({
        ...fixture.options,
        welcome: sponsor?.welcome,
        engine: local?.engine ?? {
          ...fixture.options.engine,
          async generate(input) {
            const answer = await fixture.options.engine.generate(input);
            await input.onText?.(answer.text);
            if (trial) answer.usage.cachedInputTokens = 3;
            return answer;
          },
          capabilities: () => fixture.options.capabilities,
        },
        nodeId: seller.id().toString(),
        catalog: records.current(),
        now: Date.now,
        ledger: new FreeSellerLedger(
          now - 1,
          limits.maxFreeBuyers,
          maxConcurrentRequests,
        ),
      }),
    },
    { relayOnly: false, limits },
  );
  const config = staticPolicy(source, seller.addr().directAddresses());
  return {
    config,
    service,
    server,
    fixture,
    address: seller.addr(),
    records,
    policy: () =>
      sellerPolicyProof(
        records.current(),
        {
          maxConcurrentRequests,
          offers: [{ maxConcurrentRequests, acceptsGyblosCredits: trial }],
        },
        signer,
      ),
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
  identity?: number[],
) {
  const source = fixture.source;
  const now = Date.now();
  source.context.now = Date.now;
  fixture.options.now = Date.now;
  source.setReadiness({ observedAt: now, validUntil: now + readinessMs });
  const seller = await endpoint(identity);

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
    renewBeforeMs: BUYER_SELECTION.snapshotMarginMs,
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
