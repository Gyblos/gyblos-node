import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchError,
  batchFail,
  requiresAgentLimits,
  type BatchChannelRequest,
  type BatchChannelResult,
} from '@gyblos/protocol/batch-channel';
import type { BatchStreamTextEvent } from '@gyblos/protocol/batch-stream';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
} from '@gyblos/protocol/constants';
import { inferenceAllowsToolCalls } from '@gyblos/protocol/inference';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchBlockExchange } from '@gyblos/transport-iroh/batch-server';

import { SELLER_ENGINE_FAILURE } from './constants';
import { createDeclaredEstimate, outputUnits } from './declared-estimate';
import type { LiveSellerOffer } from './seller-offer-set';

const PAID_QUESTIONS: readonly string[] = [
  BATCH_METHODS.PREPARE,
  BATCH_METHODS.EXECUTE,
];

interface Cut {
  at: number;
  ms: number;
}
interface PendingCut {
  cut: Cut;
  requestId: string;
  channelId: string;
}
type Cuts = Map<string, Cut[]>;
const LONGEST_CUT_MS = SELLER_LONG_REQUESTS.unpaidBudgetMs / 2;
type PendingCuts = Map<string, PendingCut[]>;
type ExecuteRequest = Extract<
  BatchChannelRequest,
  { method: typeof BATCH_METHODS.EXECUTE }
>;

export function usesWindow(method: BatchChannelRequest['method']) {
  return method === BATCH_METHODS.OPEN || PAID_QUESTIONS.includes(method);
}

export function isLongRequest(request: BatchChannelRequest) {
  if (request.method === BATCH_METHODS.PREPARE)
    return request.params.agentLimits === true;
  return (
    request.method === BATCH_METHODS.EXECUTE &&
    requiresAgentLimits(request.params.input)
  );
}

export const mayRunLong = (request: BatchChannelRequest) =>
  isLongRequest(request) ||
  (request.method === BATCH_METHODS.EXECUTE &&
    inferenceAllowsToolCalls(request.params.input));

export const cutToolCall = (
  request: BatchChannelRequest,
  reply: BatchChannelResult,
) =>
  request.method === BATCH_METHODS.EXECUTE &&
  inferenceAllowsToolCalls(request.params.input) &&
  'value' in reply &&
  reply.value.finishReason === ENGINE_DONE_REASONS.LENGTH &&
  reply.value.usage.outputTokens === 0;

export function requireBlocksForLongRequest(
  request: BatchChannelRequest,
  live: Pick<LiveSellerOffer, 'meter'>,
  blockMode: boolean,
) {
  if (
    !blockMode &&
    live.meter.stablePrefix &&
    request.method === BATCH_METHODS.EXECUTE &&
    isLongRequest(request) &&
    !inferenceAllowsToolCalls(request.params.input)
  )
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
}

function forget(cuts: Cuts, unapproved: PendingCuts, peer: string) {
  cuts.delete(peer);
  unapproved.delete(peer);
}

function keepPending(cuts: Cuts, unapproved: PendingCuts, peer: string) {
  const pending = unapproved.get(peer);
  if (!pending) return;
  const list = cuts.get(peer) ?? [];
  const kept = pending.filter((entry) => list.includes(entry.cut));
  if (kept.length) unapproved.set(peer, kept);
  else unapproved.delete(peer);
}

function pruneCuts(cuts: Cuts, unapproved: PendingCuts, now: () => number) {
  const since = now() - SELLER_LONG_REQUESTS.windowMs;
  for (const [peer, list] of cuts) {
    const kept = list.filter((cut) => cut.at > since);
    if (kept.length) cuts.set(peer, kept);
    else forget(cuts, unapproved, peer);
    keepPending(cuts, unapproved, peer);
  }
}

function evictStalest(cuts: Cuts, unapproved: PendingCuts) {
  let stalest: [string, number] | undefined;
  for (const [peer, list] of cuts) {
    const last = list.at(-1)?.at ?? 0;
    if (!stalest || last < stalest[1]) stalest = [peer, last];
  }
  if (stalest) forget(cuts, unapproved, stalest[0]);
}

function recordCut(
  cuts: Cuts,
  unapproved: PendingCuts,
  peer: string,
  started: number,
  tokens: number,
  now: () => number,
) {
  pruneCuts(cuts, unapproved, now);
  if (!cuts.has(peer) && cuts.size >= SELLER_LONG_REQUESTS.maxBuyers)
    evictStalest(cuts, unapproved);
  const at = now();
  const answers = Math.min(
    SELLER_LONG_REQUESTS.maxCuts / 2,
    Math.max(1, Math.ceil(tokens / BATCH_CHANNEL.standardOutputTokens)),
  );
  const { unpaidBudgetMs, maxCuts } = SELLER_LONG_REQUESTS;
  const ms = Math.min(
    LONGEST_CUT_MS,
    Math.max(at - started, (answers * unpaidBudgetMs) / maxCuts),
  );
  const cut = { at, ms };
  cuts.set(
    peer,
    [...(cuts.get(peer) ?? []), cut].slice(-SELLER_LONG_REQUESTS.maxCuts),
  );
  keepPending(cuts, unapproved, peer);
  return cut;
}

function recordUnapproved(
  cuts: Cuts,
  unapproved: PendingCuts,
  peer: string,
  started: number,
  tokens: number,
  request: ExecuteRequest,
  now: () => number,
) {
  const cut = recordCut(cuts, unapproved, peer, started, tokens, now);
  unapproved.set(peer, [
    ...(unapproved.get(peer) ?? []),
    {
      cut,
      requestId: request.params.requestId,
      channelId: request.params.channelId,
    },
  ]);
}

function approveCut(
  cuts: Cuts,
  unapproved: PendingCuts,
  peer: string,
  requestId: string,
  channelId: string,
) {
  const pending = unapproved.get(peer) ?? [];
  const index = pending.findIndex(
    (entry) => entry.requestId === requestId && entry.channelId === channelId,
  );
  if (index < 0) return;
  const cut = pending[index];
  if (!cut) return;
  pending.splice(index, 1);
  if (pending.length) unapproved.set(peer, pending);
  else unapproved.delete(peer);
  const kept = (cuts.get(peer) ?? []).filter((entry) => entry !== cut.cut);
  if (kept.length) cuts.set(peer, kept);
  else cuts.delete(peer);
}

function stoppedTime(now: () => number) {
  const stops: Cuts = new Map();
  const none: PendingCuts = new Map();
  return {
    total(peer: string) {
      pruneCuts(stops, none, now);
      return stops.get(peer)?.[0]?.ms ?? 0;
    },
    add(peer: string, started: number, longestMs = Infinity) {
      const spent = this.total(peer);
      const at = stops.get(peer)?.[0]?.at ?? now();
      if (!stops.has(peer) && stops.size >= SELLER_LONG_REQUESTS.maxBuyers)
        evictStalest(stops, none);
      const ms = Math.min(longestMs, Math.max(0, now() - started));
      stops.set(peer, [{ at, ms: spent + ms }]);
    },
  };
}

export function createLongRequestBudget(enabled: boolean, now: () => number) {
  const cuts: Cuts = new Map();
  const unapproved: PendingCuts = new Map();
  const stops = stoppedTime(now);
  return {
    admit(request: BatchChannelRequest, peer: string) {
      const long = isLongRequest(request);
      if (!long && !PAID_QUESTIONS.includes(request.method)) return undefined;
      if (long && !enabled) return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      pruneCuts(cuts, unapproved, now);
      const unpaid = (cuts.get(peer) ?? []).reduce(
        (total, cut) => total + cut.ms,
        stops.total(peer),
      );
      if (unpaid >= SELLER_LONG_REQUESTS.unpaidBudgetMs)
        return batchFail(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED);
      if (request.method !== BATCH_METHODS.EXECUTE) return undefined;
      const started = now();
      return {
        stopped: () => stops.add(peer, started),
        toolCallCut: () => stops.add(peer, started, LONGEST_CUT_MS),
        unpaid(tokens = 0) {
          recordUnapproved(
            cuts,
            unapproved,
            peer,
            started,
            tokens,
            request,
            now,
          );
        },
      };
    },
    approved(peer: string, requestId: string, channelId: string) {
      approveCut(cuts, unapproved, peer, requestId, channelId);
    },
  };
}

const SELLER_FAULTS: readonly string[] = [
  PAID_EXECUTION_CODES.ENGINE,
  PAID_EXECUTION_CODES.INTERNAL,
  SESSION_CODES.UNAVAILABLE,
  SESSION_CODES.BUSY,
];

const invalidAnswer = (error: unknown) =>
  error instanceof Error &&
  SELLER_ENGINE_FAILURE in error &&
  error[SELLER_ENGINE_FAILURE] === ENGINE_ERROR_CODES.INVALID_RESPONSE;

export function observeOutput(
  onDelta:
    ((text: string, event: BatchStreamTextEvent) => Promise<void>) | undefined,
  blocks: BatchBlockExchange | undefined,
  long: boolean,
) {
  let published = false;
  let undelivered = false;
  const delivered = { text: '' };
  const deliver = async (text: boolean, delivery: () => Promise<void>) => {
    if (text) published = true;
    try {
      await delivery();
    } catch (error) {
      undelivered = true;
      throw error;
    }
  };
  return {
    stopped: (error: unknown, halt: AbortSignal | undefined) =>
      invalidAnswer(error) ||
      (halt?.aborted === true &&
        batchError(error).code === SESSION_CODES.REQUEST_DECLINED),
    unpaidTokens: (reply?: BatchChannelResult) =>
      reply && 'value' in reply
        ? reply.value.usage.outputTokens
        : createDeclaredEstimate().output(outputUnits(delivered)),
    cut(error: unknown, signal: AbortSignal, halt: AbortSignal | undefined) {
      const { code } = batchError(error);
      if (signal.aborted || undelivered) return true;
      if (code === SESSION_CODES.REQUEST_DECLINED)
        return !halt?.aborted && (long || published);
      if (code === PAID_EXECUTION_CODES.TIMEOUT) return long || published;
      return (
        published && (!SELLER_FAULTS.includes(code) || invalidAnswer(error))
      );
    },
    onDelta: onDelta
      ? (text: string, event: BatchStreamTextEvent) => {
          delivered.text += text;
          return deliver(Boolean(text), () => onDelta(text, event));
        }
      : undefined,
    blocks: blocks
      ? (
          checkpoint: Parameters<BatchBlockExchange>[0],
          accept: Parameters<BatchBlockExchange>[1],
          acknowledged?: () => void,
        ) =>
          deliver(!checkpoint.terminal && Boolean(checkpoint.text), () =>
            blocks(checkpoint, accept, acknowledged),
          )
      : undefined,
  };
}
