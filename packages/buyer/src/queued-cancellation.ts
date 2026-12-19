import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import type { buyerApiKeyExecutors } from './api-key-execution';
import { FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { BuyerSessionAccess } from './free-http';
import type { ChatRequestDispatch } from './model-routes';
import { hasEmptyBody, matchesPolicy } from './policy-request';
import type { executionSlots } from './session-serial';

export type QueuedChats = Map<string, () => boolean>;

export function queuedRequest(request: IncomingMessage, pending: QueuedChats) {
  const id = request.headers[BUYER_API.QUEUE_ID_HEADER];
  if (typeof id !== 'string' || !BUYER_API.POLICY_PATTERN.test(id)) return;
  let waitingForSeller = false;
  return {
    id,
    sellerWait: (waiting: boolean) => {
      waitingForSeller = waiting;
    },
    register: (entered: () => boolean, controller: AbortController) =>
      pending.set(id, () => {
        if ((entered() && !waitingForSeller) || controller.signal.aborted)
          return false;
        controller.abort(new FreeBuyerError(FREE_BUYER_CODES.CANCELLED));
        return true;
      }),
    close: () => pending.delete(id),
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
  const stopped =
    owner &&
    policy &&
    queue &&
    request.method === 'POST' &&
    request.headers.origin === undefined &&
    matchesPolicy(request, policy) &&
    hasEmptyBody(request) &&
    pending.get(queue.id)?.();
  response
    .writeHead(stopped ? HTTP_STATUS.noContent : HTTP_STATUS.forbidden, {
      'cache-control': 'no-store',
    })
    .end();
  return true;
}

type Executors = ReturnType<typeof buyerApiKeyExecutors>;

export function scheduledExecutors(
  schedule: ReturnType<typeof executionSlots>,
  { execute, stream }: Executors,
  sessionAccess?: BuyerSessionAccess,
) {
  let entered = false;
  let queued = false;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const enter = <T>(signal: AbortSignal, run: () => Promise<T>) => {
    queued = true;
    return schedule(signal, async (waited) => {
      if (
        sessionAccess &&
        ((waited && !(await sessionAccess.check().catch(() => false))) ||
          !sessionAccess.valid())
      )
        throw new FreeBuyerError(FREE_BUYER_CODES.CANCELLED);
      signal.throwIfAborted();
      entered = true;
      queued = false;
      return run();
    });
  };
  return {
    dispatch,
    watch: (controller) =>
      sessionAccess?.watch(controller, () => dispatch.dispatched),
    entered: () => entered,
    queued: () => queued,
    execute: (input, signal, delta, model) =>
      enter(signal, () => execute(input, signal, delta, model)),
    stream:
      stream &&
      ((input, signal, delta, model) =>
        enter(signal, () => stream(input, signal, delta, model))),
  } satisfies Executors & {
    dispatch: ChatRequestDispatch;
    watch(controller: AbortController): (() => void) | undefined;
    queued(): boolean;
    entered(): boolean;
  };
}
