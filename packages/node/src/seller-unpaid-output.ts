import { batchError } from '@gyblos/protocol/batch-channel';
import type { BatchStreamTextEvent } from '@gyblos/protocol/batch-stream';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchBlockExchange } from '@gyblos/transport-iroh/batch-server';

import { SELLER_ENGINE_FAILURE } from './constants';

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
) {
  let published = false;
  let undelivered = false;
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
    cut(error: unknown, signal: AbortSignal, halt: AbortSignal | undefined) {
      const { code } = batchError(error);
      if (signal.aborted || undelivered) return true;
      if (halt?.aborted && code === SESSION_CODES.REQUEST_DECLINED)
        return false;
      if (code === PAID_EXECUTION_CODES.TIMEOUT) return true;
      return (
        published && (!SELLER_FAULTS.includes(code) || invalidAnswer(error))
      );
    },
    onDelta: onDelta
      ? (text: string, event: BatchStreamTextEvent) =>
          deliver(Boolean(text), () => onDelta(text, event))
      : undefined,
    blocks: blocks
      ? (
          checkpoint: Parameters<BatchBlockExchange>[0],
          accept: Parameters<BatchBlockExchange>[1],
        ) =>
          deliver(!checkpoint.terminal && Boolean(checkpoint.text), () =>
            blocks(checkpoint, accept),
          )
      : undefined,
  };
}
