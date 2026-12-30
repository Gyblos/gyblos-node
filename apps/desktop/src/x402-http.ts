// Bounded host-side responses from the owner-authenticated loopback buyer.
import { HTTP_STATUS, LOCALHOST, ROUTES } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { withBatchOutputLimit } from '@gyblos/protocol/batch-channel';
import {
  BUYER_API,
  type BuyerApiPolicy,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { desktopBuyerFailure } from './buyer-error';
import { recordNetwork } from './network/model';
import { NEVER_SENT_REASON } from './never-sent';
import type { X402Budget } from './x402-budget';
import {
  DESKTOP_X402,
  PaidSellerLimitError,
  paidSellerLimitNotice,
  StaleSellerOffer,
  x402Policy,
} from './x402-model';
import { answerRecordable } from './x402-uncertain';

export type RenewSellerChoice = () => Promise<DesktopSellerChoice | undefined>;
export type DesktopSellerChoice =
  BuyerSellerChoice | typeof OFFER_PRICING_KINDS.FREE | typeof BUYER_API.AUTO;
export type DesktopRoute = NonNullable<BuyerApiPolicy['autoRoutes']>[number] & {
  picked?: true;
};
export function policyForRoute(
  policy: BuyerApiPolicy,
  route?: NonNullable<BuyerApiPolicy['autoRoutes']>[number],
  paid = false,
) {
  if (!route) return policy;
  const routed = { ...policy, model: route.id, maxTokens: route.maxTokens };
  return paid ? withBatchOutputLimit(routed) : routed;
}

export function policyForSeller(
  policy: BuyerApiPolicy,
  choice?: BuyerSellerChoice,
): BuyerApiPolicy {
  if (!choice) return policy;
  return withBatchOutputLimit({
    ...policy,
    model: choice.modelId,
    maxTokens: Math.min(choice.contextTokens, policy.maxTokens),
  });
}
export function chatHeaders(
  token: string,
  policyId: string,
  explicitFree?: boolean,
) {
  return {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
    'if-match': '"' + policyId + '"',
    ...(explicitFree && {
      [BUYER_API.EXPLICIT_FREE_HEADER]: OFFER_PRICING_KINDS.FREE,
    }),
  };
}
export function sellerFields(choice?: DesktopSellerChoice) {
  if (choice === OFFER_PRICING_KINDS.FREE)
    return { [BUYER_API.FREE_ONLY_FIELD]: true };
  if (choice === BUYER_API.AUTO) return { [BUYER_API.AUTO_FIELD]: true };
  return choice && { [BUYER_API.SELLER_CHOICE_FIELD]: choice };
}

export class BuyerResponseTooLarge extends Error {}

export async function readJson(response: Response, allowError = false) {
  if ((!response.ok && !allowError) || !response.body)
    throw new Error('Buyer did not complete the request');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > DESKTOP_X402.MAX_RESPONSE)
        throw new BuyerResponseTooLarge('Buyer response is too large');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const value: unknown = JSON.parse(text);
  return value;
}
async function buyerPolicyAction(
  connection: { url: URL; token: string; policy: BuyerApiPolicy },
  request: typeof fetch,
  path:
    | typeof BUYER_API.RECONCILE_POOL_PATH
    | typeof BUYER_API.PAID_PREPARATION_PATH,
  signal: AbortSignal,
) {
  const response = await request(new URL(path, connection.url), {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      authorization: 'Bearer ' + connection.token,
      'if-match': '"' + connection.policy.policyId + '"',
    },
  });
  await response.body?.cancel();
  return response.status;
}
export async function cancelQueuedChat(
  connection: { url: URL; token: string; policy: BuyerApiPolicy },
  request: typeof fetch,
  id: string,
) {
  const response = await request(
    new URL(BUYER_API.CANCEL_QUEUED_PATH, connection.url),
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(DESKTOP_X402.STATUS_MS),
      headers: {
        ...chatHeaders(connection.token, connection.policy.policyId),
        [BUYER_API.QUEUE_ID_HEADER]: id,
      },
    },
  );
  await response.body?.cancel();
  return response.status;
}
export async function reconcileBuyerPool(
  connection: { url: URL; token: string; policy: BuyerApiPolicy },
  expected: BuyerApiPolicy,
  request: typeof fetch,
) {
  const { policy } = connection;
  if (
    policy.payer !== expected.payer ||
    policy.mint !== expected.mint ||
    policy.network !== expected.network
  )
    throw new Error('Buyer connection changed');
  const status = await buyerPolicyAction(
    connection,
    request,
    BUYER_API.RECONCILE_POOL_PATH,
    AbortSignal.timeout(DESKTOP_X402.REQUEST_MS),
  );
  if (status !== HTTP_STATUS.noContent) throw new Error('Unconfirmed payment');
}
// The response must come from the same buyer process that will receive the later chat.
export async function waitForPaidBuyer(
  connection: {
    url: URL;
    token: string;
    policy: BuyerApiPolicy;
    preparesPaidChat: boolean;
  },
  request: typeof fetch,
  external: AbortSignal,
) {
  if (!connection.preparesPaidChat || connection.policy.maxAtomic === '0')
    return;
  const status = await buyerPolicyAction(
    connection,
    request,
    BUYER_API.PAID_PREPARATION_PATH,
    AbortSignal.any([external, AbortSignal.timeout(DESKTOP_X402.REQUEST_MS)]),
  ).catch(() => undefined);
  external.throwIfAborted();
  if (status === HTTP_STATUS.noContent) return;
  if (status === HTTP_STATUS.serviceUnavailable)
    throw desktopBuyerFailure(
      {
        code: BUYER_API.TOKENIZER_UNAVAILABLE,
        [BUYER_API.NEVER_SENT_FIELD]: true,
      },
      connection.policy,
    );
  throw new PaidSellerLimitError(
    'The local buyer could not prepare this chat. Reconnect the buyer and select the seller again.',
    NEVER_SENT_REASON.RESTART_APP,
  );
}

export async function currentChoice(
  choice: DesktopSellerChoice | undefined,
  renew: RenewSellerChoice | undefined,
  signal: AbortSignal,
) {
  if (typeof choice !== 'object' || choice.expiresAt > Date.now())
    return choice;
  const renewed = await renew?.();
  signal.throwIfAborted();
  if (typeof renewed !== 'object' || renewed.expiresAt <= Date.now())
    throw new StaleSellerOffer(
      'The selected seller or terms changed. Refresh the listing before sending.',
    );
  return renewed;
}

export function buyerEndpoint(input: unknown) {
  if (typeof input !== 'string') throw new Error('Enter a local buyer URL');
  const url = new URL(input);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== LOCALHOST ||
    !url.port ||
    url.pathname !== ROUTES.inference ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Use the local buyer URL at http://127.0.0.1:port/v1/chat/completions',
    );
  return url;
}

export function buyerToken(token: unknown) {
  if (
    typeof token !== 'string' ||
    token.length < DESKTOP_X402.MIN_TOKEN_LENGTH ||
    token.length > DESKTOP_X402.MAX_TOKEN_LENGTH ||
    /[\s\r\n]/.test(token)
  )
    throw new Error('Enter the local buyer API key');
  return token;
}

export function assertBuyerOwner(
  connection: { url: URL; token: string; policy: BuyerApiPolicy } | null,
  owner: { url: string; token: string } | undefined,
  policyId?: string,
) {
  if (
    connection &&
    (!owner ||
      connection.token !== owner.token ||
      connection.url.href !== owner.url)
  )
    throw new PaidSellerLimitError(
      'Only the buyer managed by this app can be configured here.',
    );
  if (connection?.policy.policyId !== policyId)
    throw new PaidSellerLimitError(
      'The buyer changed. Select the seller again.',
    );
}

export function assertFreeBudget(
  current: Awaited<ReturnType<X402Budget['summary']>>,
  id: string,
) {
  if (!current.available || current.blocked || !answerRecordable(current, id))
    throw new Error('Chat history is unavailable or needs review.');
}
function paidSellerLimitReason(
  { maxAtomic, paidAuto }: Pick<BuyerApiPolicy, 'maxAtomic' | 'paidAuto'>,
  {
    available,
    blocked,
  }: Pick<Awaited<ReturnType<X402Budget['summary']>>, 'available' | 'blocked'>,
) {
  if (blocked)
    return available ? NEVER_SENT_REASON.PAYMENT_CHECKING : undefined;
  return maxAtomic === '0' && !paidAuto
    ? NEVER_SENT_REASON.PAID_OFF
    : undefined;
}
export function validateChoice(
  choice: BuyerSellerChoice | typeof BUYER_API.AUTO | undefined,
  policy: BuyerApiPolicy,
  current: Awaited<ReturnType<X402Budget['summary']>>,
) {
  if (
    (current.active || !choice) &&
    current.policy?.policyId !== policy.policyId
  )
    throw new Error(
      'Buyer policy changed. Finish the previous budget before authorizing another.',
    );
  if (choice) {
    if (choice === BUYER_API.AUTO && !policy.paidAuto)
      throw new PaidSellerLimitError(
        'Enable paid Auto in Billing first.',
        NEVER_SENT_REASON.PAID_OFF,
      );
    if (typeof choice === 'object' && choice.expiresAt <= Date.now())
      throw new StaleSellerOffer('Seller listing expired');
    const notice = paidSellerLimitNotice(policy, current);
    if (notice)
      throw new PaidSellerLimitError(
        notice,
        paidSellerLimitReason(policy, current),
      );
  }
}

export async function buyerConnection(
  response: Response,
  url: URL,
  token: string,
  managed: boolean,
  network: SolanaNetwork,
) {
  const policy = x402Policy(await readJson(response));
  if (recordNetwork(policy.network) !== network)
    throw new Error('Connect a buyer on the network selected in the app.');
  return {
    url,
    token,
    managed,
    policy,
    cancelsQueued:
      response.headers.get(BUYER_API.CANCEL_QUEUED_HEADER) ===
      BUYER_API.CANCEL_QUEUED_PATH,
    reconcilesPool:
      response.headers.get(BUYER_API.RECONCILE_POOL_HEADER) ===
      BUYER_API.RECONCILE_POOL_PATH,
    preparesPaidChat:
      response.headers.get(BUYER_API.PAID_PREPARATION_HEADER) ===
      BUYER_API.PAID_PREPARATION_PATH,
  };
}
