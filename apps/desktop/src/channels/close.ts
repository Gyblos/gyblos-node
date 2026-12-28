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
import { CHANNEL_CLOSE_LIMITS } from './constants';

interface Sidecar {
  post(message: unknown): boolean;
  listen(callback: (message: unknown) => void): (() => void) | null;
}
const UNAVAILABLE: ChannelCloseReply = { code: SESSION_CODES.UNAVAILABLE };

type LateReply = (reply: ChannelCloseReply) => void;

export function closeThroughBuyer(
  buyer: Sidecar,
  nodeId: string,
  timeoutMs: number,
  late?: LateReply,
): Promise<ChannelCloseReply | null> {
  const id = randomUUID();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | null = null;
    let waiting = true;
    const finish = (reply: ChannelCloseReply | null) => {
      clearTimeout(timer);
      stop?.();
      if (waiting) resolve(reply);
      else if (reply) late?.(reply);
    };
    const giveUp = () => {
      resolve(UNAVAILABLE);
      if (!late) return finish(UNAVAILABLE);
      waiting = false;
      timer = setTimeout(() => {
        stop?.();
      }, CHANNEL_CLOSE_LIMITS.lateMs);
    };
    stop = buyer.listen((message) => {
      const reply = parseChannelCloseReply(message, id);
      if (reply !== undefined) finish(reply ?? UNAVAILABLE);
    });
    if (!stop) return finish(null);
    timer = setTimeout(giveUp, timeoutMs);
    if (!buyer.post({ kind: BUYER_SIDECAR.CLOSE_CHANNEL, id, nodeId }))
      finish(null);
  });
}

const CLOSABLE: readonly string[] = [
  BUYER_CHANNEL_STATES.OPEN,
  BUYER_CHANNEL_STATES.RECHARGING,
  BUYER_CHANNEL_STATES.EXPIRING,
];
const failed = (
  code: Extract<ChannelCloseReply, { code: unknown }>['code'],
): DesktopChannelClose => ({ outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code });

export function desktopChannelClose(ports: {
  rows(): Promise<BuyerChannelRow[]>;
  close(nodeId: string, late: LateReply): Promise<ChannelCloseReply | null>;
  withdraw(channelId: string): Promise<void>;
  lateFailed(): void;
}) {
  return async (nodeId: string): Promise<DesktopChannelClose> => {
    const row = (await ports.rows()).find(
      (item) => item.sellerNodeId === nodeId,
    );
    if (row?.state === BUYER_CHANNEL_STATES.UNCERTAIN)
      return failed(SESSION_CODES.UNVERIFIED);
    if (!row || !CLOSABLE.includes(row.state))
      return failed(SESSION_CODES.INVALID);
    const unsettled = (reply: ChannelCloseReply) =>
      !('code' in reply) &&
      !reply.settlement &&
      reply.channelId === row.channelId;
    const reply = await ports.close(nodeId, (answer) => {
      if (unsettled(answer))
        void ports.withdraw(row.channelId).catch(ports.lateFailed);
    });
    if (!reply) return { outcome: CHANNEL_CLOSE_OUTCOME.NOT_RUNNING };
    if ('code' in reply) return failed(reply.code);
    if (reply.channelId !== row.channelId)
      return failed(SESSION_CODES.UNAVAILABLE);
    if (reply.settlement)
      return {
        outcome: CHANNEL_CLOSE_OUTCOME.CLOSED,
        refundedAtomic: reply.settlement.refundedAtomic,
        ...(reply.settlement.refundLost && { refundLost: true as const }),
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
  retry(channelId: string): Promise<boolean>;
}) {
  return async (nodeId: string) => {
    const row = (await ports.rows()).find(
      (item) => item.sellerNodeId === nodeId,
    );
    if (row?.state !== BUYER_CHANNEL_STATES.RETURNING || !row.channelId)
      return false;
    return ports.retry(row.channelId);
  };
}
