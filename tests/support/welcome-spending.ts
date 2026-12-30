import assert from 'node:assert/strict';

import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { createControlQuote } from '@gyblos/core/control-quotes';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { CREDIT_MODELS } from '@gyblos/free-credits/constants';
import {
  createSellerFreeOffers,
  type createPromotionBudget,
} from '@gyblos/node/free-offers';
import { listedPrices } from '@gyblos/node/seller-offer';
import {
  CACHE_USAGE_OPTION,
  FREE_CHAT_ROLES,
  FREE_CREDIT,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type {
  InferenceOfferV2,
  SignedOfferV2,
} from '@gyblos/protocol/control-types';
import { signFreeCreditMessage } from '@gyblos/protocol/free-credit';
import {
  buildFreeExecutionRequest,
  welcomeUse,
} from '@gyblos/protocol/free-execution';
import { signOfferV2 } from '@gyblos/protocol/offer-v2';
import {
  bytesHex,
  publicAddressBytes,
} from '@gyblos/protocol/public-validation';
import type { Signer } from '@gyblos/protocol/signing';

import { controlFixture } from './control-fixture';
import { buyer, gyblos, ORIGIN, seller } from './free-credits-fixture';
import { BUDGET, claimedFixture } from './free-credits-usage-helpers';
import { fakeLiveOffer } from './seller-offers';

export async function authorizeWelcome(
  quote: SignedOfferV2,
  grant: string,
  sign: Signer,
) {
  return {
    grant,
    useSignature: await signFreeCreditMessage(
      'use',
      welcomeUse(quote, grant),
      sign,
    ),
  };
}
export async function welcomeFixture(
  refuse = false,
  loseReport: boolean | 'body' | 'conflict' = false,
  reasoning = false,
  options?: RequestOption[],
  cache?: { price?: string },
  claim?: Awaited<ReturnType<typeof claimedFixture>> & { user: typeof buyer },
) {
  const { credit, grant } = claim ?? (await claimedFixture());
  const user = claim?.user ?? buyer;
  const id = CREDIT_MODELS.QWEN3_8_FLASH;
  const node = bytesHex(publicAddressBytes(seller.address));
  const peer = bytesHex(publicAddressBytes(user.address));
  const source = await controlFixture();
  const signed = await createControlQuote(
    source.request,
    source.context,
    source.ownerSigner,
  );
  let now = signed.offer.issuedAt;
  const { live } = fakeLiveOffer(0, now, {}, id);
  live.offer = {
    kind: OFFER_PRICING_KINDS.PAID,
    promotionBudgetUsdMicros: BUDGET,
    modelId: id,
    reasoning: reasoning ? [REASONING_LEVELS.LOW] : live.offer.reasoning,
    prices: {
      inputAtomicPerMtok: '1000000',
      outputAtomicPerMtok: '2000000',
      ...(cache?.price !== undefined && {
        cachedInputAtomicPerMtok: cache.price,
      }),
    },
    ...(options ? { options } : {}),
  };
  const prices = listedPrices(live.offer);
  const quote = await signOfferV2(
    {
      ...signed.offer,
      network: MAINNET,
      mint: MAINNET_USDC,
      model: live.model,
      selection: live.selection,
      reasoning: reasoning ? REASONING_LEVELS.LOW : signed.offer.reasoning,
      prices,
      nodeId: node,
      buyerNodeId: peer,
      ...(cache
        ? { options: [...(options ?? []), CACHE_USAGE_OPTION] }
        : options && { options }),
    },
    source.ownerSigner,
  );
  const ask = async (terms: Partial<InferenceOfferV2> = {}, own = grant) => {
    const signed = await signOfferV2(
      { ...quote.offer, ...terms },
      source.ownerSigner,
    );
    return buildFreeExecutionRequest(
      signed,
      {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
        maxTokens: 10,
      },
      await authorizeWelcome(signed, own, user.signer),
    );
  };
  const request = await ask();
  const calls: string[] = [];
  const generate = live.engine.generate.bind(live.engine);
  live.engine.generate = async (...args) => {
    calls.push('generate');
    const held = credit
      .dump('credit_reservations')
      .reduce(
        (total, row) =>
          total + Number(row.actual_usd_micros ?? row.reserved_usd_micros),
        0,
      );
    assert.ok(held >= 1000);
    const debited = credit
      .dump('credit_grants')
      .reduce(
        (total, row) => total + BUDGET - Number(row.remaining_usd_micros),
        0,
      );
    assert.equal(debited, held);
    return generate(...args);
  };
  let outage = false;
  let rejected = false;
  let reserveReply: (() => Response) | undefined;
  let afterPost: ((path: string) => void) | undefined;
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    const data: unknown = JSON.parse(String(init?.body));
    assert.doesNotMatch(JSON.stringify(data), /hello|answer/u);
    if (outage && path === FREE_CREDIT.reportPath)
      throw new Error('synthetic-secret');
    if (reserveReply && path === FREE_CREDIT.reservePath) return reserveReply();
    if (refuse) return new Response(null, { status: 403 });
    if (rejected && path === FREE_CREDIT.reportPath)
      return Response.json(
        { error: FREE_CREDIT.alreadyReported },
        { status: 409 },
      );
    const response = await credit.post(path, data);
    afterPost?.(path);
    if (loseReport && path === FREE_CREDIT.reportPath) {
      const interrupted = typeof loseReport === 'string';
      const status = loseReport === 'conflict' ? 409 : 200;
      loseReport = false;
      if (interrupted)
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error('disconnected'));
            },
          }),
          { status },
        );
      throw new Error('synthetic lost response');
    }
    return Response.json(response.body, { status: response.status });
  };
  const ledger = new FreeSellerLedger(now - 1, 1);
  const diagnostics: unknown[] = [];
  const serve = (
    allowed = node,
    reserveBudget: ReturnType<typeof createPromotionBudget> = async () =>
      async () => {},
    create = createSellerFreeOffers,
  ) =>
    create(() => [live], {
      owner: quote.offer.owner,
      nodeId: node,
      now: () => now,
      ledger,
      welcome: {
        origin: ORIGIN,
        grantKey: gyblos.address,
        reserveBudget,
        diagnostics: (record) => {
          diagnostics.push(record);
        },
        sign: seller.signer,
        nodes: [{ node: allowed, id }],
        send,
      },
    });
  return {
    calls,
    credit,
    request,
    ask,
    replyToReserve(reply: () => Response) {
      reserveReply = reply;
    },
    serve,
    peer,
    prices,
    live,
    ledger,
    diagnostics,
    dropReports() {
      outage = true;
    },
    reject() {
      rejected = true;
    },
    failReports() {
      afterPost = (path) => {
        if (path === FREE_CREDIT.reportPath)
          throw new Error('synthetic secret');
      };
    },
    expire() {
      afterPost = () => {
        now = quote.offer.expiresAt;
      };
    },
  };
}
