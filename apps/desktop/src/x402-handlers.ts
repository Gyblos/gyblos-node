import {
  BUYER_API,
  parseAutoPrices,
  type BuyerApiPolicy,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { controlAtomic } from '@gyblos/protocol/control-validation';

// Fixed main-frame actions; explorer destinations come only from confirmed stored records.
import {
  parseWhenExhaustedSetting,
  type ChannelSetting,
  type ChannelSettings,
} from './channel-settings';
import { NEVER_SENT_REASON } from './never-sent';
import type { X402Budget } from './x402-budget';
import type {
  DesktopSellerChoice,
  RenewSellerChoice,
  X402Client,
} from './x402-client';
import { actionFailure, exhaustedSeller } from './x402-failure';
import type { DesktopRoute } from './x402-http';
import {
  effectiveX402Policy,
  PaidSellerLimitError,
  StaleSellerOffer,
  x402Id,
  x402PolicyExplorer,
  type X402Progress,
  type X402Result,
} from './x402-model';
import { replacementConfirmation, selectedSeller } from './x402-replacement';
import { chargeFollowUp, checkPayment, type ReviewCharge } from './x402-review';
import { requireShownPrice } from './x402-shown-price';
import { managedChannelBuyer, type ChannelTermsPort } from './x402-startup';
import { X402_ACTION } from './x402/constants';

type Owner = { contents: unknown; mainFrame(): unknown; destroyed(): boolean };
type Sender = { sender: unknown; senderFrame: unknown };
async function referenceAction(
  input: Record<string, unknown>,
  client: X402Client,
  budget: X402Budget,
  open: (url: string) => Promise<void>,
  copy: (value: string) => void,
) {
  if (input.action === X402_ACTION.EXPLORER && x402Id(input.id)) {
    const record = (await budget.summary()).records.find(
      (item) => item.id === input.id,
    );
    if (!record?.transaction) throw new Error('Confirmed payment not found');
    await open(x402PolicyExplorer(record.transaction, record.policy));
    return true;
  }
  if (
    input.action === X402_ACTION.COPY_PAYER ||
    input.action === X402_ACTION.COPY_MINT
  ) {
    const policy = effectiveX402Policy(await budget.summary(), client.policy());
    if (!policy || input.policyId !== policy.policyId)
      throw new Error('Buyer wallet changed. Review Billing before copying.');
    copy(input.action === X402_ACTION.COPY_PAYER ? policy.payer : policy.mint);
    return true;
  }
  return false;
}
export interface ManagedBuyerPorts extends ChannelTermsPort {
  start(): Promise<void>;
  configure?(
    maxAtomic: string,
    policyId?: string,
    autoPrices?: TokenPricesV2 | null,
  ): Promise<void>;
  changing?(): boolean;
  channelSettings?(): ChannelSettings | undefined;
  configureWhenExhausted?(
    setting: ChannelSetting,
    policyId: string,
  ): Promise<void>;
  review?: ReviewCharge;
  changed?(): void;
}
function sendResponse(
  client: X402Client,
  owner: Owner,
  frame: unknown,
  id: string,
  prompt: string,
  progress?: (value: X402Progress) => void,
  choice?: DesktopSellerChoice,
  route?: DesktopRoute,
  replacementConfirmed = false,
  renew?: RenewSellerChoice,
) {
  const gone = () => owner.destroyed() || owner.mainFrame() !== frame;
  return client.send(
    id,
    prompt,
    progress
      ? (text) => {
          if (gone()) {
            client.stop(id);
            return;
          }
          progress({ id, text });
        }
      : undefined,
    choice,
    route,
    replacementConfirmed,
    renew,
    progress &&
      ((sellerBusy) => {
        if (!gone()) progress({ id, sellerBusy });
      }),
  );
}
function buyerAction(owner: Owner, event: Sender, args: readonly unknown[]) {
  if (
    owner.destroyed() ||
    event.sender !== owner.contents ||
    event.senderFrame !== owner.mainFrame() ||
    args.length !== 1 ||
    !args[0] ||
    typeof args[0] !== 'object' ||
    Array.isArray(args[0])
  )
    throw new Error('Unsupported buyer request');
  return args[0] as Record<string, unknown>;
}
async function selectedOffer(
  policy: ReturnType<X402Client['policy']>,
  input: Record<string, unknown>,
  resolveOffer?: (
    id: string,
  ) => BuyerSellerChoice | undefined | Promise<BuyerSellerChoice | undefined>,
) {
  if (input.auto === true) {
    if (
      'freeOnly' in input ||
      'offerId' in input ||
      !policy ||
      input.policyId !== policy.policyId
    )
      throw new PaidSellerLimitError(
        'Select Auto again for the current buyer.',
        NEVER_SENT_REASON.CHOOSE_AGAIN,
      );
    const route = policy.autoRoutes?.find(
      (item) => item.modelId === input.model,
    );
    if (!route)
      throw new PaidSellerLimitError(
        'This buyer cannot serve the selected model.',
        NEVER_SENT_REASON.MODEL_UNAVAILABLE,
      );
    if (policy.maxAtomic === '0') return undefined;
    return policy.paidAuto === true ? BUYER_API.AUTO : OFFER_PRICING_KINDS.FREE;
  }
  if (input.freeOnly === true) {
    if (input.offerId || !policy || input.policyId !== policy.policyId)
      throw new PaidSellerLimitError(
        'Select the free model again.',
        NEVER_SENT_REASON.CHOOSE_AGAIN,
      );
    return OFFER_PRICING_KINDS.FREE;
  }
  if (!input.offerId && policy && policy.maxAtomic !== '0')
    throw new PaidSellerLimitError(
      'Select a seller before sending.',
      NEVER_SENT_REASON.CHOOSE_AGAIN,
    );
  const selected =
    typeof input.offerId === 'string'
      ? await resolveOffer?.(input.offerId)
      : undefined;
  if ('offerId' in input && !selected)
    throw new StaleSellerOffer(
      'Refresh the model list to verify this seller and its current price.',
    );
  if (selected && (!input.policyId || input.policyId !== policy?.policyId))
    throw new PaidSellerLimitError(
      'Select the seller again to confirm the current channel terms.',
      NEVER_SENT_REASON.CHOOSE_AGAIN,
    );
  if (selected) requireShownPrice(input.shownPrices, selected);
  return selected;
}
function pickedFreeRoute(
  name: unknown,
  policy: ReturnType<X402Client['policy']>,
): DesktopRoute | undefined {
  return typeof name === 'string' && policy
    ? { id: name, modelId: name, maxTokens: policy.maxTokens, picked: true }
    : undefined;
}
async function selectionFor(
  client: X402Client,
  input: Record<string, unknown>,
  resolve?: Parameters<typeof selectedOffer>[2],
) {
  const policy = client.policy();
  const selected = await selectedOffer(policy, input, resolve);
  if (client.policy()?.policyId !== policy?.policyId)
    throw new PaidSellerLimitError(
      'The buyer changed. Select the model again.',
      NEVER_SENT_REASON.CHOOSE_AGAIN,
    );
  return {
    selected,
    route:
      input.auto === true
        ? policy?.autoRoutes?.find((item) => item.modelId === input.model)
        : typeof selected === 'object'
          ? undefined
          : pickedFreeRoute(input.model, policy),
  };
}
function configureAction(
  managed: ManagedBuyerPorts | undefined,
  input: Record<string, unknown>,
): Promise<boolean> | false {
  if (managed?.changing?.() && input.action !== X402_ACTION.STATUS)
    throw new PaidSellerLimitError(
      'Wait for the buyer settings to finish updating.',
    );
  if (input.action === X402_ACTION.CONFIGURE_WHEN_EXHAUSTED) {
    if (!managed?.configureWhenExhausted || typeof input.policyId !== 'string')
      throw new Error('Buyer unavailable');
    return managed
      .configureWhenExhausted(
        parseWhenExhaustedSetting(input.setting),
        input.policyId,
      )
      .then(() => true);
  }
  if (input.action !== X402_ACTION.CONFIGURE_PAID || !managed?.configure)
    return managed?.configureChannels?.(input) ?? false;
  if (input.policyId !== undefined && typeof input.policyId !== 'string')
    throw new Error('Invalid buyer policy');
  const maxAtomic = controlAtomic(input.maxAtomic);
  if (maxAtomic === '0')
    throw new PaidSellerLimitError('Enter a positive maximum per response.');
  if (input.autoPrices === undefined)
    return managed.configure(maxAtomic, input.policyId).then(() => true);
  const rates =
    input.autoPrices === null ? null : parseAutoPrices(input.autoPrices);
  return managed.configure(maxAtomic, input.policyId, rates).then(() => true);
}
function channelSettings(client: X402Client, managed?: ManagedBuyerPorts) {
  return managedChannelBuyer(client) ? managed?.channelSettings?.() : undefined;
}
async function failedAction(
  action: unknown,
  error: unknown,
  seller: string | undefined,
  client: X402Client,
  budget: X402Budget,
  managed?: ManagedBuyerPorts,
) {
  const current = await buyerStatus(client, budget, managed);
  const failure = actionFailure(
    action,
    current.summary.blocked ||
      (action === X402_ACTION.REVIEW && !!current.summary.uncertain),
    error,
    channelSettings(client, managed),
    client.policy()?.automaticChannels !== false,
  );
  return { ...current, ...failure, ...exhaustedSeller(failure, seller) };
}
async function buyerStatus(
  client: X402Client,
  budget: X402Budget,
  managed?: ManagedBuyerPorts,
) {
  const channels = channelSettings(client, managed);
  return {
    ...(channels && { channels }),
    ...(client.canCheckChannels() && { canCheckChannels: true as const }),
    ...(client.managed() && { managed: true as const }),
    summary: await budget.summary(),
    policy: client.policy(),
  };
}
export function createX402Handlers(
  client: X402Client,
  budget: X402Budget,
  owner: Owner,
  open: (url: string) => Promise<void>,
  managed?: ManagedBuyerPorts,
  copy: (value: string) => void = () => {
    throw new Error('Clipboard unavailable');
  },
  progress?: (value: X402Progress) => void,
  resolveOffer?: (
    id: string,
  ) => BuyerSellerChoice | undefined | Promise<BuyerSellerChoice | undefined>,
) {
  const summary = () => buyerStatus(client, budget, managed);
  const followUp = chargeFollowUp(budget, owner.destroyed, managed);
  return async (
    event: Sender,
    args: readonly unknown[],
  ): Promise<X402Result> => {
    const input = buyerAction(owner, event, args);
    let seller: string | undefined;
    try {
      if (input.action === X402_ACTION.STATUS) followUp();
      if (await configureAction(managed, input)) return await summary();
      if (await manageBuyer(input.action, managed, client, budget))
        return await summary();
      if (input.action === X402_ACTION.CONNECT)
        await client.connect(input.url, input.token);
      else if (
        input.action === X402_ACTION.AUTHORIZE &&
        typeof input.limitAtomic === 'string'
      )
        await client.authorize(input.limitAtomic);
      else if (
        input.action === X402_ACTION.SEND &&
        x402Id(input.id) &&
        typeof input.prompt === 'string'
      ) {
        const confirmed = replacementConfirmation(input);
        const select = () => selectionFor(client, input, resolveOffer);
        const { selected, route } = await select();
        seller = selectedSeller(selected);
        const reply = await sendResponse(
          client,
          owner,
          event.senderFrame,
          input.id,
          input.prompt,
          progress,
          selected,
          route,
          confirmed,
          async () => (await select()).selected,
        );
        return {
          ...(await summary()),
          reply: {
            text: reply.text,
            model: reply.model,
            metrics: reply.metrics,
            ...(reply.continued && { continued: reply.continued }),
          },
        };
      } else if (input.action === X402_ACTION.STOP && x402Id(input.id))
        client.stop(input.id);
      else if (input.action === X402_ACTION.FINISH) await budget.finish();
      else if (
        input.action !== X402_ACTION.STATUS &&
        !(await referenceAction(input, client, budget, open, copy))
      )
        throw new Error('Unsupported buyer request');
      return await summary();
    } catch (error) {
      if (input.action === X402_ACTION.SEND) followUp(true);
      return failedAction(input.action, error, seller, client, budget, managed);
    }
  };
}

async function manageBuyer(
  action: unknown,
  managed: ManagedBuyerPorts | undefined,
  client: X402Client,
  budget: X402Budget,
) {
  if (
    (action === X402_ACTION.START_BUYER || action === X402_ACTION.STATUS) &&
    managed &&
    !client.policy()
  ) {
    if ((await budget.summary()).blocked)
      throw new Error('Payment needs review');
    await managed.start();
    return true;
  } else if (action === X402_ACTION.REVIEW && managed?.review) {
    await checkPayment(budget, managed.review, client);
    return true;
  }
  return false;
}
