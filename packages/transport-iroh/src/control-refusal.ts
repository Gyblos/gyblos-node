import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  CONTROL_ALPN,
  CONTROL_CODES,
  CONTROL_REFUSAL,
  FREE_EXECUTION,
  FREE_STREAM,
} from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { PeerConnectionError } from '@gyblos/protocol/peer';

import { HTTP_OVER_IROH } from './constants';

const { requestsPerWindow, rateWindowMs } = TRANSPORT_LIMITS;
const EXPLAINED_CLOSE = new RegExp(
  `^closed by peer: (.+) \\(code ${CONTROL_REFUSAL.closeCode}\\)$`,
);
const LIMITED = new RegExp(
  `^${CONTROL_REFUSAL.limit} (\\d{1,${CONTROL_REFUSAL.maxDigits}})$`,
);
const detail = (reason: string | null | undefined) =>
  EXPLAINED_CLOSE.exec(reason ?? '')?.[1] ?? reason;
const UNEXPLAINED = `closed by peer: ${HTTP_OVER_IROH.streamCloseCode}`;
const EXPLAINED: ReadonlySet<string> = new Set([
  CONTROL_ALPN,
  FREE_EXECUTION.alpn,
  FREE_STREAM.alpn,
]);
const EXECUTIONS = new WeakMap<object, Map<string, number[]>>();

export class SellerLimitError extends ControlError {
  constructor(
    readonly waitMs: number,
    readonly inferred: boolean,
  ) {
    super(CONTROL_CODES.LIMIT);
    this.name = 'SellerLimitError';
  }
}
export class SellerBusyClose extends ControlError {
  constructor() {
    super(CONTROL_CODES.BUSY);
    this.name = 'SellerBusyClose';
  }
}

export function refusalClose(
  alpn: string,
  limitedMs: number | undefined,
): [bigint, number[]] {
  if (!EXPLAINED.has(alpn)) return [HTTP_OVER_IROH.streamCloseCode, []];
  const reason =
    limitedMs === undefined
      ? CONTROL_REFUSAL.busy
      : `${CONTROL_REFUSAL.limit} ${Math.ceil(limitedMs)}`;
  return [CONTROL_REFUSAL.closeCode, [...Buffer.from(reason)]];
}

export function noteExecution(endpoint: object, nodeId: string) {
  const sellers = EXECUTIONS.get(endpoint) ?? new Map<string, number[]>();
  EXECUTIONS.set(endpoint, sellers);
  const sent = sellers.get(nodeId) ?? [];
  sellers.delete(nodeId);
  sellers.set(nodeId, [...sent, performance.now()].slice(-requestsPerWindow));
  if (sellers.size > TRANSPORT_LIMITS.maxPeers)
    sellers.delete(sellers.keys().next().value as string);
}

export const closedBusy = (reason: string | null | undefined) =>
  detail(reason) === CONTROL_REFUSAL.busy;

function unexplainedWaitMs(endpoint: object, nodeId: string) {
  const sent = EXECUTIONS.get(endpoint)?.get(nodeId);
  if (sent?.length !== requestsPerWindow) return undefined;
  const left = sent[0]! + rateWindowMs - performance.now();
  return left > 0 ? left : undefined;
}

export function controlRefusal(
  reason: string | null,
  endpoint: object,
  nodeId: string,
) {
  if (closedBusy(reason)) return new SellerBusyClose();
  const told = LIMITED.exec(detail(reason) ?? '')?.[1];
  const waitMs =
    told !== undefined
      ? Math.min(Number(told), rateWindowMs)
      : reason === UNEXPLAINED
        ? unexplainedWaitMs(endpoint, nodeId)
        : undefined;
  return waitMs === undefined
    ? undefined
    : new SellerLimitError(waitMs, told === undefined);
}

export function asksAgain(error: unknown) {
  if (error instanceof PeerConnectionError) return error.retryable;
  return (
    !(error instanceof ControlError) ||
    error instanceof SellerBusyClose ||
    (error instanceof SellerLimitError && error.inferred)
  );
}

export const sellerWaitMs = (error: unknown) =>
  error instanceof SellerLimitError ? error.waitMs : undefined;
