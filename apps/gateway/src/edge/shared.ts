import nodeCrypto from 'node:crypto';

import { z } from 'zod';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';
import { controlInteger } from '@gyblos/protocol/control-validation';
import { parseQuotedPrices } from '@gyblos/protocol/pricing-v2';

import {
  COMMANDS,
  CREDITS,
  ERRORS,
  HOST,
  LIMITS,
  PROVIDERS,
  SHARED,
  STATUS,
} from '../constants';
import {
  limitedText,
  parseInvitations,
  parseJson,
  record,
  selectModel,
  sharedBuyer,
  type Chat,
  type Invitation,
  type Member,
} from '../contract';
import { problem, reject } from './http';
import type { GatewayEnv, GatewayPorts } from './types';

const slot = z.strictObject({
  id: z.string().refine(sharedBuyer),
  secret: z
    .string()
    .min(LIMITS.secret)
    .max(LIMITS.connectionKeyMax - LIMITS.secret)
    .regex(/^[!-~]+$/),
  models: z.array(z.string().min(1).max(LIMITS.modelLen)).max(SHARED.maxModels),
  buyerNode: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  promotions: z.array(z.string()).min(1).max(WELCOME_NODES.length).optional(),
});
const pool = z.array(slot).min(1).max(SHARED.maxSlots);

function unbilled(bindings: GatewayEnv) {
  return (
    bindings.CREDITS_ENABLED !== CREDITS.enabled &&
    bindings.STRIPE_ENABLED !== CREDITS.enabled
  );
}
export function publicAccess(bindings: GatewayEnv) {
  return (
    (bindings.OPEN_SIGNUP === SHARED.enabled ||
      bindings.OPEN_SIGNUP === SHARED.existing) &&
    unbilled(bindings)
  );
}
export function signupOpen(bindings: GatewayEnv) {
  return (
    bindings.OPEN_SIGNUP === SHARED.enabled && freeBuyers(bindings).length > 0
  );
}
export function freeBuyers(bindings: GatewayEnv) {
  if (
    (!publicAccess(bindings) &&
      !(bindings.OPEN_SIGNUP === SHARED.invited && unbilled(bindings))) ||
    !bindings.GITHUB_CLIENT_ID ||
    !/^[A-Za-z0-9_.-]+$/.test(bindings.GITHUB_CLIENT_ID) ||
    !bindings.GITHUB_CLIENT_SECRET ||
    !bindings.SHARED_BUYERS
  )
    return [];
  try {
    const entries = pool.parse(parseJson(bindings.SHARED_BUYERS));
    const ids = new Set<string>();
    const invitations = parseInvitations(bindings.ACCOUNTS);
    if (
      bindings.OPEN_SIGNUP === SHARED.invited &&
      !invitations.some((row) => 'managedOnly' in row)
    )
      return [];
    const secrets = new Set(
      invitations.flatMap((row) => ('secret' in row ? [row.secret] : [])),
    );
    const free = new Set(entries.flatMap((row) => row.models));
    if (
      !free.size &&
      (!bindings.PROMOTION_CREDITS || !bindings.PROMOTION_SIGNING_KEY)
    )
      return [];
    const buyers = new Set<string>();
    for (const { id, secret, models, buyerNode, promotions } of entries) {
      if (promotions) {
        if (
          !buyerNode ||
          buyers.has(buyerNode) ||
          new Set(promotions).size !== promotions.length ||
          promotions.some(
            (name) =>
              free.has(name) || !WELCOME_NODES.some(({ id }) => id === name),
          )
        )
          return [];
        buyers.add(buyerNode);
      } else if (buyerNode || !models.length) return [];
      if (
        ids.has(id) ||
        secrets.has(secret) ||
        new Set(models).size !== models.length ||
        models.some((model) => selectModel(model).provider !== PROVIDERS.GYBLOS)
      )
        return [];
      ids.add(id);
      secrets.add(secret);
    }
    return entries.map(({ id, secret, models, buyerNode, promotions }) => ({
      account: { id, secret, login: id },
      models,
      ...(buyerNode && promotions
        ? { sponsor: { buyerNode, promotions } }
        : {}),
    }));
  } catch {
    return [];
  }
}
export function promotionSlots(bindings: GatewayEnv) {
  if (!bindings.PROMOTION_SIGNING_KEY || !bindings.PROMOTION_CREDITS) return [];
  return freeBuyers(bindings).flatMap(({ account, sponsor }) =>
    sponsor ? [{ account, ...sponsor }] : [],
  );
}
function invitation(bindings: GatewayEnv, id: string) {
  return parseInvitations(bindings.ACCOUNTS).find((row) => row.id === id);
}
function publicMember(id: string): Member {
  return {
    shared: true,
    id,
    login: 'github-' + id,
    name: SHARED.ownerPrefix + id,
  };
}
function invitedMember(
  bindings: GatewayEnv,
  invite: Invitation | undefined,
): Member | undefined {
  if (!invite || 'secret' in invite || !freeBuyers(bindings).length)
    return invite;
  return { shared: true, id: invite.id, login: invite.login, name: invite.id };
}
async function publicAccount({ DB }: GatewayEnv, id: string) {
  const { results } = await DB.prepare(
    'SELECT EXISTS (SELECT 1 FROM credit_orders WHERE owner=user.id) AS ordered FROM user WHERE name=?',
  )
    .bind(SHARED.ownerPrefix + id)
    .all();
  return results[0];
}
export async function webMember(
  bindings: GatewayEnv,
  id: unknown,
): Promise<Member | undefined> {
  if (typeof id !== 'string' || !BUYER_ACCOUNT_ID.test(id)) return;
  const invite = invitation(bindings, id);
  if (publicAccess(bindings)) {
    const existing = await publicAccount(bindings, id);
    if (
      existing?.ordered === 1 ||
      (!invite && (existing || signupOpen(bindings)))
    )
      return publicMember(id);
  }
  if (invite && 'secret' in invite) return;
  return invitedMember(bindings, invite);
}
export function accountName(member: Member) {
  return 'shared' in member ? member.name : member.id;
}
export async function currentMember(
  bindings: GatewayEnv,
  name: unknown,
): Promise<Member | undefined> {
  if (typeof name !== 'string') return;
  if (!name.startsWith(SHARED.ownerPrefix))
    return invitedMember(bindings, invitation(bindings, name));
  const id = name.slice(SHARED.ownerPrefix.length);
  if (!publicAccess(bindings) || !BUYER_ACCOUNT_ID.test(id)) return;
  if (
    invitation(bindings, id) &&
    (await publicAccount(bindings, id))?.ordered !== 1
  )
    return;
  return publicMember(id);
}

export class NoSlot extends Error {
  constructor(readonly busy: boolean) {
    super(ERRORS.UNAVAILABLE);
  }
}

export interface SponsoredModel {
  id: string;
  inputMicrosPerMillion?: number;
  outputMicrosPerMillion?: number;
}

export function sponsoredModel(
  id: string,
  value: unknown,
): SponsoredModel | undefined {
  if (value === undefined) return { id };
  try {
    const prices = parseQuotedPrices(value, undefined);
    const inputMicrosPerMillion = controlInteger(
      Number(prices.inputAtomicPerMtok),
    );
    const outputMicrosPerMillion = controlInteger(
      Number(prices.outputAtomicPerMtok),
    );
    if (!inputMicrosPerMillion && !outputMicrosPerMillion) return;
    return { id, inputMicrosPerMillion, outputMicrosPerMillion };
  } catch {
    return;
  }
}

function freeListing(model: Record<string, unknown>) {
  if (model.trial !== false) return false;
  if (model.prices === undefined) return true;
  try {
    const prices = parseQuotedPrices(model.prices, undefined);
    return (
      prices.inputAtomicPerMtok === HOST.zero &&
      prices.outputAtomicPerMtok === HOST.zero
    );
  } catch {
    return false;
  }
}

export async function sharedCatalog(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  signal: AbortSignal,
) {
  const replies = await Promise.allSettled(
    freeBuyers(bindings).map(async ({ account, models, sponsor }) => {
      const response = await ports.bridge(account, COMMANDS.MODELS, {}, signal);
      const result = parseJson(await limitedText(response, LIMITS.console));
      if (!response.ok || !record(result) || !Array.isArray(result.models))
        return;
      const available = new Set(
        result.models
          .filter(record)
          .filter(freeListing)
          .map((row) => row.id),
      );
      const welcome =
        sponsor && result.buyerNode === sponsor.buyerNode
          ? result.models.filter(record).filter((row) => row.trial === true)
          : [];
      return {
        ids: models.filter((id) => available.has(id)),
        buyerNode: sponsor?.buyerNode,
        promotions:
          sponsor?.promotions.flatMap((id) => {
            const listing = welcome.find((row) => row.id === id);
            const model = listing && sponsoredModel(id, listing.prices);
            return model ? [model] : [];
          }) ?? [],
      };
    }),
  );
  const unique = new Set<string>();
  const promotions = new Map<string, SponsoredModel[]>();
  let connected = false;
  for (const reply of replies) {
    if (reply.status === 'fulfilled' && reply.value) {
      connected = true;
      for (const id of reply.value.ids) unique.add(id);
      if (reply.value.buyerNode && reply.value.promotions.length)
        promotions.set(reply.value.buyerNode, reply.value.promotions);
    }
  }
  return { connected, ids: [...unique], promotions };
}

export function sharedChat(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  chat: Chat,
  signal: AbortSignal,
) {
  const eligible = freeBuyers(bindings).filter((row) =>
    row.models.includes(chat.model),
  );
  if (!eligible.length) return reject(ERRORS.MODEL, STATUS.MISSING);
  return async () => {
    let busy = false;
    while (eligible.length) {
      signal.throwIfAborted();
      const [slot] = eligible.splice(nodeCrypto.randomInt(eligible.length), 1);
      if (!slot) break;
      try {
        const reply = await ports.bridge(
          slot.account,
          COMMANDS.CHAT,
          chat,
          signal,
        );
        if (reply.status !== STATUS.AUTH) return reply;
        await reply.body?.cancel().catch(() => {});
        return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
      } catch (error) {
        if (!(error instanceof NoSlot)) throw error;
        busy ||= error.busy;
      }
    }
    return busy
      ? problem(ERRORS.RATE, STATUS.BUSY)
      : problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
  };
}
