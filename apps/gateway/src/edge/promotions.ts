import {
  parseWelcome,
  WELCOME_STATUS as W,
  WELCOME_OFFER,
} from '@gyblos/config/desktop-login';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  CLAIM_ERRORS,
  parseFreeCreditToken,
  signFreeCreditClaim,
  WELCOME_OFFER_DIGEST,
} from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { COMMANDS, ERRORS, JSON_TYPE, LIMITS, STATUS } from '../constants';
import { limitedText, parseJson, record, type Chat } from '../contract';
import { problem, reject } from './http';
import {
  NoSlot,
  promotionSlots,
  sharedCatalog,
  type SponsoredModel,
} from './shared';
import type { GatewayEnv, GatewayPorts } from './types';

type Slot = ReturnType<typeof promotionSlots>[number];
interface Member {
  id: string;
  createdAt: number;
  node: string | null;
}
function unavailable(): never {
  return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
}
async function membership(bindings: GatewayEnv, id: string): Promise<Member> {
  const {
    results: [row],
  } = await bindings.DB.prepare(
    'SELECT created_at, buyer_node FROM promotion_members WHERE github_id=?',
  )
    .bind(id)
    .all();
  if (
    !row ||
    typeof row.created_at !== 'number' ||
    !(row.buyer_node === null || typeof row.buyer_node === 'string')
  )
    return unavailable();
  return { id, createdAt: row.created_at, node: row.buyer_node };
}
export async function prepareSigner(bindings: GatewayEnv): Promise<GatewayEnv> {
  if (!bindings.PROMOTION_CREDITS || !bindings.PROMOTION_SIGNING_KEY)
    return bindings;
  const { PROMOTION_SIGNING_KEY: encoded, ...disabled } = bindings;
  if (
    typeof encoded !== 'string' ||
    typeof bindings.PROMOTION_CREDITS.fetch !== 'function'
  )
    return disabled;
  try {
    const key = await crypto.subtle.importKey(
      'pkcs8',
      Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)),
      { name: 'Ed25519' },
      false,
      ['sign'],
    );
    return { ...disabled, PROMOTION_SIGNING_KEY: key };
  } catch {
    return disabled;
  }
}
async function balance(
  bindings: GatewayEnv,
  member: Member,
  slot: Slot,
  claim: boolean,
  signal: AbortSignal,
) {
  const key = bindings.PROMOTION_SIGNING_KEY;
  if (!key || typeof key === 'string' || !bindings.PROMOTION_CREDITS)
    return unavailable();
  const buyer = publicAddressFromHex(slot.buyerNode);
  const claimToken = await signFreeCreditClaim(
    {
      buyer,
      claim,
      accountId: Number(member.id),
      createdAt: member.createdAt,
      issuedAt: Date.now(),
      offerDigest: WELCOME_OFFER_DIGEST,
    },
    async (bytes) =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', key, bytes)),
  );
  const response = await bindings.PROMOTION_CREDITS.fetch(
    new Request(new URL(FREE_CREDIT.claimPath, 'https://credits.internal'), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': JSON_TYPE },
      body: JSON.stringify({ claimToken }),
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(LIMITS.metadataTimeout),
      ]),
    }),
  );
  return creditResponse(response, buyer, claim);
}

async function creditResponse(
  response: Response,
  buyer: string,
  claim: boolean,
) {
  const data = parseJson(await limitedText(response, LIMITS.console));
  if (!record(data)) return unavailable();
  if (!response.ok) {
    switch (data.error) {
      case CLAIM_ERRORS.ACCOUNT_TOO_NEW:
        return { state: W.YOUNG };
      case CLAIM_ERRORS.CAMPAIGN_FULL:
        return { state: W.FULL };
      case CLAIM_ERRORS.ALREADY_CLAIMED:
        return { state: W.OTHER };
      case CLAIM_ERRORS.EXPIRED:
        return { state: W.EXPIRED };
      default:
        return unavailable();
    }
  }
  const info = parseWelcome(data);
  if (
    !claim &&
    info.status === W.ELIGIBLE &&
    data.valueUsdMicros === WELCOME_OFFER.valueUsdMicros &&
    data.grantTtlDays === WELCOME_OFFER.grantTtlDays
  )
    return { state: W.ELIGIBLE };
  if (
    info.status !== W.GRANTED ||
    info.expiresAt <= Date.now() ||
    typeof data.grant !== 'string'
  )
    return unavailable();
  const { payload } = parseFreeCreditToken(data.grant);
  if (payload.buyer !== buyer || payload.valueUsdMicros < info.valueUsdMicros)
    return unavailable();
  return {
    state: W.GRANTED,
    expires: info.expiresAt,
    promotion: { grant: data.grant, valueUsdMicros: info.valueUsdMicros },
  };
}

export async function promotionalModels(
  bindings: GatewayEnv,
  id: string,
  models: Map<string, SponsoredModel[]>,
  signal: AbortSignal,
) {
  if (!models.size || !promotionSlots(bindings).length) return [];
  const member = await membership(bindings, id);
  const slot = promotionSlots(bindings).find(
    (entry) => entry.buyerNode === member.node,
  );
  if (!slot || !models.has(slot.buyerNode)) return [];
  const info = await balance(bindings, member, slot, false, signal);
  return info.promotion?.valueUsdMicros
    ? (models.get(slot.buyerNode) ?? [])
    : [];
}

export async function promotionTrial(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  id: string,
  confirmation: Record<string, unknown> | undefined,
  signal: AbortSignal,
) {
  const slots = promotionSlots(bindings);
  if (!slots.length) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const claim = confirmation !== undefined;
  const reviewed = confirmation?.models;
  if (claim && !Array.isArray(reviewed)) return reject();
  const member = await membership(bindings, id);
  const { promotions } = await sharedCatalog(bindings, ports, signal);
  const available = slots.filter((candidate) =>
    promotions.has(candidate.buyerNode),
  );
  if (!member.node && !available.length) return unavailable();
  const slot = member.node
    ? slots.find((candidate) => member.node === candidate.buyerNode)
    : available[Number(id) % available.length];
  if (!slot) return unavailable();
  const models = promotions.get(slot.buyerNode)?.map((row) => row.id) ?? [];
  if (claim && !models.length) return unavailable();
  if (
    Array.isArray(reviewed) &&
    (reviewed.length !== models.length ||
      models.some((model, index) => model !== reviewed[index]))
  )
    return reject(ERRORS.MODEL, STATUS.CONFLICT);
  if (claim && !member.node) {
    const pinned = await bindings.DB.prepare(
      'UPDATE promotion_members SET buyer_node=? WHERE github_id=? AND (buyer_node IS NULL OR buyer_node=?)',
    )
      .bind(slot.buyerNode, id, slot.buyerNode)
      .run();
    if (!pinned.meta.changes) return unavailable();
  }
  const initial = await balance(bindings, member, slot, claim, signal);
  const info =
    claim && initial.state === W.OTHER
      ? await balance(bindings, member, slot, false, signal)
      : initial;
  return {
    existing: initial.state === W.OTHER,
    body: {
      state: info.state,
      models,
      ...(info.promotion && {
        remaining: info.promotion.valueUsdMicros,
        expires: info.expires,
      }),
    },
  };
}

export function promotionChat(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  id: string,
  chat: Chat,
  signal: AbortSignal,
) {
  const slots = promotionSlots(bindings).filter((row) =>
    row.promotions.includes(chat.model),
  );
  if (!slots.length) return;
  return async () => {
    try {
      const member = await membership(bindings, id);
      if (!member.node) return problem(ERRORS.CREDIT, STATUS.FUNDS);
      const slot = slots.find((row) => row.buyerNode === member.node);
      if (!slot) return problem(ERRORS.MODEL, STATUS.MISSING);
      const { promotion } = await balance(
        bindings,
        member,
        slot,
        false,
        signal,
      );
      if (!promotion?.valueUsdMicros)
        return problem(ERRORS.CREDIT, STATUS.FUNDS);
      signal.throwIfAborted();
      const reply = await ports.bridge(
        slot.account,
        COMMANDS.CHAT,
        { chat, promotion },
        signal,
      );
      if (reply.status !== STATUS.AUTH) return reply;
      await reply.body?.cancel().catch(() => {});
    } catch (error) {
      if (error instanceof NoSlot && error.busy)
        return problem(ERRORS.RATE, STATUS.BUSY);
    }
    return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
  };
}
