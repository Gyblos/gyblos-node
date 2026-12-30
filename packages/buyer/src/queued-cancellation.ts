import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import {
  KeyQuestionHeld,
  type buyerApiKeyExecutors,
} from './api-key-execution';
import { FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { BuyerSessionAccess } from './free-http';
import type { ChatRequestDispatch } from './model-routes';
import { hasEmptyBody, matchesPolicy } from './policy-request';
import type { QuestionPlace } from './question-line';
import { aborted } from './selection-dials';
import { sellerBusyNotice } from './seller-busy-notice';

export type QueuedChats = Map<string, () => number>;

export function queueId(request: IncomingMessage) {
  const id = request.headers[BUYER_API.QUEUE_ID_HEADER];
  return typeof id === 'string' && BUYER_API.POLICY_PATTERN.test(id)
    ? id
    : undefined;
}

export function queuedRequest(
  request: IncomingMessage,
  pending: QueuedChats,
  onSellerWait?: (queueId: string, busy: boolean) => void,
) {
  const id = queueId(request);
  if (id === undefined) return;
  const notice =
    onSellerWait && sellerBusyNotice((busy) => onSellerWait(id, busy));
  return {
    id,
    register: (dispatch: ChatRequestDispatch, controller: AbortController) => {
      if (notice) dispatch.notice = notice;
      pending.set(id, () => {
        if (controller.signal.aborted) return HTTP_STATUS.forbidden;
        if (dispatch.endRest) {
          dispatch.endRest();
          return HTTP_STATUS.accepted;
        }
        if (dispatch.questionSent) return HTTP_STATUS.forbidden;
        controller.abort(new FreeBuyerError(FREE_BUYER_CODES.CANCELLED));
        return HTTP_STATUS.noContent;
      });
    },
    close: () => {
      notice?.close();
      pending.delete(id);
    },
  };
}

export function cancelQueuedRequest(
  request: IncomingMessage,
  response: ServerResponse,
  owner: boolean,
  policy: BuyerApiPolicy | undefined,
  pending: QueuedChats,
) {
  if (request.url !== BUYER_API.CANCEL_QUEUED_PATH) return false;
  const queue = queuedRequest(request, pending);
  const allowed =
    owner &&
    policy &&
    queue &&
    request.method === 'POST' &&
    request.headers.origin === undefined &&
    matchesPolicy(request, policy) &&
    hasEmptyBody(request);
  const status = allowed ? pending.get(queue.id)?.() : undefined;
  response
    .writeHead(status ?? HTTP_STATUS.forbidden, {
      'cache-control': 'no-store',
    })
    .end();
  return true;
}

type WaitClock = Required<Pick<ChatRequestDispatch, 'hold' | 'allowance'>>;
type Executors = ReturnType<typeof buyerApiKeyExecutors>;

export function scheduledExecutors(
  { schedule, refresh }: QuestionPlace,
  { execute, stream }: Executors,
  sessionAccess?: BuyerSessionAccess,
) {
  let waits = 0;
  const dispatch: ChatRequestDispatch = {
    paid: false,
    dispatched: false,
    askedAt: performance.now(),
    windowReady: refresh,
  };
  const enter = async <T>(
    signal: AbortSignal,
    run: () => Promise<T>,
    returned?: Promise<void>,
  ): Promise<T> => {
    const resume = dispatch.hold?.();
    if (returned) await Promise.race([returned, aborted(signal)]);
    return schedule(signal, async () => {
      if (
        sessionAccess &&
        (!(await sessionAccess.check().catch(() => false)) ||
          !sessionAccess.valid())
      )
        throw new FreeBuyerError(FREE_BUYER_CODES.CANCELLED);
      signal.throwIfAborted();
      resume?.();
      return run();
    }).catch((error: unknown) => {
      if (!(error instanceof KeyQuestionHeld)) throw error;
      return enter(signal, run, error.returned);
    });
  };
  return {
    dispatch,
    watch: (controller) =>
      sessionAccess?.watch(controller, () => dispatch.dispatched),
    clock({ hold, allowance }: WaitClock) {
      dispatch.allowance = allowance;
      dispatch.hold = () => {
        const resume = hold();
        waits++;
        return () => {
          waits--;
          resume();
        };
      };
    },
    queued: () => waits > 0 && !dispatch.dispatched,
    execute: (input, signal, delta, model) =>
      enter(signal, () => execute(input, signal, delta, model)),
    stream:
      stream &&
      ((input, signal, delta, model) =>
        enter(signal, () => stream(input, signal, delta, model))),
  } satisfies Executors & {
    dispatch: ChatRequestDispatch;
    watch(controller: AbortController): (() => void) | undefined;
    clock(waits: WaitClock): void;
    queued(): boolean;
  };
}
