import nodeCrypto from 'node:crypto';

import { z } from 'zod';

import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import {
  CREDITS,
  ERRORS,
  FUNDING,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  MANAGED_LIMIT_HEADER,
  MANAGED_POLICY,
  MANAGED_RATES_HEADER,
  MANAGED_TRANSPORT,
  PLAYGROUND,
  PROVIDERS,
  STATUS,
} from '../constants';
import {
  parseAccounts,
  parseJson,
  reviewedRates,
  selectModel,
  type Account,
  type Chat,
} from '../contract';
import {
  channelCost,
  grossPrices,
  priceFor,
  ratesFor,
} from '../managed-pricing';
import { reject } from './http';
import { freeBuyers } from './shared';
import type { GatewayEnv, Principal } from './types';

const rate = z
  .string()
  .max(PUBLIC_RECORD_LIMITS.maxAtomicDigits)
  .regex(/^(0|[1-9][0-9]*)$/);
const name = z.string().min(1).max(LIMITS.modelLen);
const term = z.strictObject({
  alias: name,
  model: name,
  inputAtomicPerMtok: rate,
  cachedInputAtomicPerMtok: rate.optional(),
  outputAtomicPerMtok: rate,
  maxInputTokens: z.int().positive().max(PUBLIC_RECORD_LIMITS.maxContextTokens),
  maxOutputTokens: z.int().positive().max(LIMITS.tokens),
});
const offer = z.strictObject({
  seller: z.string().regex(/^[a-f0-9]{64}$/),
  secret: z
    .string()
    .min(LIMITS.secret)
    .max(LIMITS.connectionKeyMax - LIMITS.secret)
    .regex(/^[!-~]+$/),
  transport: z.enum(MANAGED_TRANSPORT).optional(),
  capacity: z.int().positive().max(MANAGED_POLICY.maxParallel).default(1),
  models: z.array(term).min(1).max(MANAGED_POLICY.maxModels),
});
type Seller = z.infer<typeof offer>;
type Model = z.infer<typeof term>;
export interface ManagedRoute {
  account: Account;
  seller: string;
  capacity: number;
  transport: NonNullable<Seller['transport']>;
  price: Model;
}
function configured(bindings: GatewayEnv): ManagedRoute[] {
  const offers = z
    .array(offer)
    .max(MANAGED_POLICY.maxSellers)
    .parse(parseJson(bindings.MANAGED_BUYERS ?? '[]'));
  const tokens = new Set([
    ...parseAccounts(bindings.ACCOUNTS).map((row) => row.secret),
    ...freeBuyers(bindings).map((row) => row.account.secret),
  ]);
  const names = new Map<string, string>();
  const sellers = new Set<string>();
  const routes: ManagedRoute[] = [];
  for (const {
    seller,
    models,
    secret,
    transport: selected,
    capacity,
  } of offers) {
    const transport = selected ?? MANAGED_TRANSPORT.NATIVE;
    if (
      sellers.has(seller) ||
      tokens.has(secret) ||
      (selected === undefined && capacity !== 1) ||
      (transport === MANAGED_TRANSPORT.NATIVE &&
        capacity > MANAGED_POLICY.maxNativeParallel) ||
      (transport === MANAGED_TRANSPORT.HTTPS && models.length !== 1)
    )
      throw Error(ERRORS.CONFIG);
    tokens.add(secret);
    sellers.add(seller);
    const id = MANAGED_ACCOUNT_PREFIX + seller;
    const seen = new Set<string>();
    for (const price of models) {
      const { alias, model } = price;
      const listed = names.get(alias);
      if (
        seen.has(alias) ||
        (transport === MANAGED_TRANSPORT.HTTPS &&
          price.cachedInputAtomicPerMtok !== undefined) ||
        selectModel(model).provider !== PROVIDERS.GYBLOS ||
        selectModel(PROVIDERS.MANAGED + '/' + alias).model !== alias ||
        (listed !== undefined && listed !== JSON.stringify(price)) ||
        ratesFor(price).maxChargeMicros < 1
      )
        throw Error(ERRORS.CONFIG);
      seen.add(alias);
      names.set(alias, JSON.stringify(price));
      routes.push({
        seller,
        account: { secret, id, login: id },
        transport,
        capacity,
        price,
      });
    }
  }
  return routes;
}
export function managedRoutes(bindings: GatewayEnv) {
  if (bindings.CREDITS_ENABLED !== CREDITS.enabled || !bindings.MANAGED_BUYERS)
    return [];
  try {
    return configured(bindings);
  } catch {
    return reject(ERRORS.CONFIG, STATUS.DOWN);
  }
}
export function managedCatalog(bindings: GatewayEnv, actor: Principal) {
  if (!actor.managed) return [];
  const unique = new Map<string, Model>();
  try {
    for (const { price } of managedRoutes(bindings))
      unique.set(price.alias, price);
  } catch {
    return [];
  }
  return Array.from(unique.values(), (price) => ({
    id: PROVIDERS.MANAGED + '/' + price.alias,
    object: 'model',
    owned_by: PROVIDERS.MANAGED,
    maxInputTokens: price.maxInputTokens,
    maxOutputTokens: price.maxOutputTokens,
    funding: FUNDING.CREDITS,
    created: 0,
    ...ratesFor(price),
  }));
}

async function preferred(request: Request, actor: Principal, total: number) {
  const hint = request.headers.get(MANAGED_POLICY.affinityHeader);
  if (!hint) return nodeCrypto.randomInt(total);
  if (!/^[!-~]+$/.test(hint) || hint.length > MANAGED_POLICY.maxKey)
    return reject();
  const data = new TextEncoder().encode(JSON.stringify([actor.owner, hint]));
  return (
    new DataView(await crypto.subtle.digest('SHA-256', data)).getUint32(0) %
    total
  );
}
export async function managedQuote(
  bindings: GatewayEnv,
  actor: Principal,
  chat: Chat,
  request: Request,
  implicitLimit: boolean,
) {
  if (!actor.managed || bindings.CREDITS_ENABLED !== CREDITS.enabled)
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const alias = selectModel(chat.model).model;
  const choices = managedRoutes(bindings).filter(
    (row) => row.price.alias === alias,
  );
  const price = choices[0]?.price;
  if (!price) return reject(ERRORS.MODEL, STATUS.MISSING);
  const output = implicitLimit
    ? Math.min(LIMITS.defaultTokens, price.maxOutputTokens)
    : (chat.max_completion_tokens ?? chat.max_tokens);
  if (
    typeof output !== 'number' ||
    !Number.isSafeInteger(output) ||
    output < 1 ||
    output > price.maxOutputTokens
  )
    return reject();
  const counts = { input: price.maxInputTokens, output };
  const ceiling = priceFor(price, counts);
  const maxAtomic = String(channelCost(price, counts));
  const consent = request.headers.get(MANAGED_LIMIT_HEADER);
  const reviewed = request.headers.get(MANAGED_RATES_HEADER);
  if (reviewed !== null || actor.keyId === PLAYGROUND) {
    if (reviewed !== reviewedRates(ratesFor(price)))
      return reject(ERRORS.LIMIT, STATUS.FORBIDDEN);
  }
  if (actor.keyId === PLAYGROUND || consent !== null) {
    if (
      !consent ||
      !/^[1-9][0-9]*$/.test(consent) ||
      !Number.isSafeInteger(Number(consent)) ||
      Number(consent) < ceiling
    )
      return reject(ERRORS.LIMIT, STATUS.FORBIDDEN);
  }
  const start =
    choices.length === 1 ? 0 : await preferred(request, actor, choices.length);
  return {
    routes: [...choices.slice(start), ...choices.slice(0, start)],
    output,
    ceiling,
    maxAtomic,
    prices: grossPrices(price),
  };
}
export type ManagedQuote = Awaited<ReturnType<typeof managedQuote>>;
