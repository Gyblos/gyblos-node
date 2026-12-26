import { randomUUID } from 'node:crypto';

import { HTTP_STATUS } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  FREE_CHAT_ROLES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import { CreditTurnFailure, DesktopBuyerFailure } from './buyer-error';
import { CHAT_FAILURE, isUnchargedFailure } from './constants';
import {
  cancelQueuedChat,
  chatHeaders,
  sellerFields,
  type buyerConnection,
  type DesktopSellerChoice,
} from './x402-http';
import { followSellerWait, type ListenBuyer } from './x402-seller-wait';
import { DESKTOP_X402 } from './x402/constants';

export const stoppedBeforeSending = () =>
  new DesktopBuyerFailure(
    CHAT_FAILURE.NOT_SENT,
    'The buyer cancelled the queued question before sending it.',
    true,
  );

export class DesktopChatRequest extends AbortController {
  welcomeOnly = false;
  creditGranted = false;
  private cancelQueued?: () => Promise<number>;
  confirmed?: Promise<boolean>;
  private posted = false;
  private unfollow?: () => void;
  constructor(
    private readonly replacementConfirmed = false,
    private readonly listen?: ListenBuyer,
    private readonly onSellerBusy?: (busy: boolean) => void,
  ) {
    super();
  }
  stop() {
    if (this.signal.aborted || this.confirmed) return false;
    if (this.cancelQueued) {
      const status = this.cancelQueued().catch(() => HTTP_STATUS.forbidden);
      this.confirmed = status.then((value) => value === HTTP_STATUS.noContent);
      void status.then((value) => {
        if (value !== HTTP_STATUS.accepted) this.abort();
        else
          AbortSignal.timeout(DESKTOP_X402.STOPPED_MS).addEventListener(
            'abort',
            () => this.abort(),
          );
      });
    } else this.abort();
    return true;
  }
  async settled<T>(work: Promise<T>) {
    try {
      return await work;
    } catch (error) {
      throw this.signal.aborted && !this.posted
        ? stoppedBeforeSending()
        : error;
    } finally {
      this.unfollow?.();
    }
  }
  async creditFailure(
    error: unknown,
    policy: BuyerApiPolicy,
    route?: NonNullable<BuyerApiPolicy['autoRoutes']>[number],
    choice?: DesktopSellerChoice,
  ) {
    if (await this.confirmed) return stoppedBeforeSending();
    const modelId = route?.modelId ?? policy.model;
    const covered =
      this.creditGranted &&
      WELCOME_NODES.some(
        ({ id, node }) =>
          id === modelId &&
          (typeof choice !== 'object' || choice.nodeId === node),
      );
    if (!covered) return error;
    const known =
      error instanceof DesktopBuyerFailure &&
      (error.neverSent ||
        isUnchargedFailure(error.code) ||
        error.code === CHAT_FAILURE.KEY_REVIEW);
    return known ? error : new CreditTurnFailure(error);
  }
  async post(
    connection: Awaited<ReturnType<typeof buyerConnection>>,
    request: typeof fetch,
    policy: BuyerApiPolicy,
    prompt: string,
    stream: boolean,
    choice: DesktopSellerChoice | undefined,
    intent: string | undefined,
    explicitFree: boolean | undefined,
    signal: AbortSignal,
  ) {
    const queueId = connection.cancelsQueued ? randomUUID() : undefined;
    const headers = chatHeaders(
      connection.token,
      policy.policyId,
      explicitFree,
    );
    if (queueId && choice && choice !== OFFER_PRICING_KINDS.FREE)
      this.cancelQueued = () => cancelQueuedChat(connection, request, queueId);
    this.posted = true;
    if (queueId && this.onSellerBusy)
      this.unfollow = followSellerWait(this.listen, queueId, this.onSellerBusy);
    const response = await request(
      new URL(
        choice ? BUYER_API.CHANNEL_CHAT_PATH : BUYER_API.CHAT_PATH,
        connection.url,
      ),
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          ...headers,
          ...(queueId && { [BUYER_API.QUEUE_ID_HEADER]: queueId }),
        },
        body: JSON.stringify({
          ...sellerFields(choice),
          ...(this.welcomeOnly && { [BUYER_API.WELCOME_ONLY_FIELD]: true }),
          ...(intent && { [BUYER_API.OPENING_INTENT_FIELD]: intent }),
          ...(intent &&
            this.replacementConfirmed && {
              [BUYER_API.REPLACEMENT_CONFIRMED_FIELD]: true,
            }),
          model: policy.model,
          messages: [{ role: FREE_CHAT_ROLES.USER, content: prompt }],
          max_tokens: policy.maxTokens,
          stream,
        }),
      },
    );
    this.cancelQueued = undefined;
    return response;
  }
}
