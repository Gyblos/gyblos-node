import { randomUUID } from 'node:crypto';

import type { BuyerChannelRow } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import {
  BUYER_SIDECAR,
  parseChannelCloseReply,
  type ChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannelClose,
} from '../channels-model';

interface Sidecar {
  post(message: unknown): boolean;
  listen(callback: (message: unknown) => void): (() => void) | null;
}
const UNAVAILABLE: ChannelCloseReply = { code: SESSION_CODES.UNAVAILABLE };

export function closeThroughBuyer(
  buyer: Sidecar,
  nodeId: string,
  timeoutMs: number,
): Promise<ChannelCloseReply> {
  const id = randomUUID();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | null = null;
    const finish = (reply: ChannelCloseReply) => {
      clearTimeout(timer);
      stop?.();
      resolve(reply);
    };
    stop = buyer.listen((message) => {
      const reply = parseChannelCloseReply(message, id);
      if (reply !== undefined) finish(reply ?? UNAVAILABLE);
    });
    if (!stop) return finish(UNAVAILABLE);
    timer = setTimeout(() => finish(UNAVAILABLE), timeoutMs);
    if (!buyer.post({ kind: BUYER_SIDECAR.CLOSE_CHANNEL, id, nodeId }))
      finish(UNAVAILABLE);
  });
}

const CLOSABLE: readonly string[] = [
  BUYER_CHANNEL_STATES.OPEN,
  BUYER_CHANNEL_STATES.EXPIRING,
];
const failed = (
  code: Extract<ChannelCloseReply, { code: unknown }>['code'],
): DesktopChannelClose => ({ outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code });

export function desktopChannelClose(ports: {
  rows(): Promise<BuyerChannelRow[]>;
  close(nodeId: string): Promise<ChannelCloseReply>;
  withdraw(channelId: string): Promise<void>;
}) {
  return async (nodeId: string): Promise<DesktopChannelClose> => {
    const row = (await ports.rows()).find(
      (item) => item.sellerNodeId === nodeId,
    );
    if (row?.state === BUYER_CHANNEL_STATES.UNCERTAIN)
      return failed(SESSION_CODES.UNVERIFIED);
    if (!row || !CLOSABLE.includes(row.state))
      return failed(SESSION_CODES.INVALID);
    const reply = await ports.close(nodeId);
    if ('code' in reply) return failed(reply.code);
    if (reply.settlement)
      return {
        outcome: CHANNEL_CLOSE_OUTCOME.CLOSED,
        refundedAtomic: reply.settlement.refundedAtomic,
      };
    await ports.withdraw(reply.channelId);
    return {
      outcome: CHANNEL_CLOSE_OUTCOME.NO_ANSWER,
      withdrawDelaySeconds: row.withdrawDelaySeconds,
    };
  };
}

export function desktopChannelRetry(ports: {
  rows(): Promise<BuyerChannelRow[]>;
  withdraw(channelId: string): Promise<void>;
}) {
  return async (nodeId: string) => {
    const row = (await ports.rows()).find(
      (item) => item.sellerNodeId === nodeId,
    );
    if (row?.state !== BUYER_CHANNEL_STATES.RETURNING || !row.channelId)
      return false;
    await ports.withdraw(row.channelId);
    return true;
  };
}
