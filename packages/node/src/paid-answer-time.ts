import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BatchChannelError,
  batchRequestMs,
  requiresAgentLimits,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { ANSWER_ENDING_MS, ANSWER_PULSE_MS } from './constants';

export function answerPulse(publish: (() => Promise<void>) | undefined) {
  let timer: NodeJS.Timeout | undefined;
  let beating: Promise<void> | undefined;
  const beat = () => {
    if (beating || !publish) return;
    beating = publish()
      .catch(() => undefined)
      .finally(() => {
        beating = undefined;
      });
  };
  return {
    began() {
      if (publish) timer ??= setInterval(beat, ANSWER_PULSE_MS);
    },
    settled: async () => {
      await beating;
    },
    async close() {
      clearInterval(timer);
      await beating;
    },
  };
}

export const answerMs = (input: BatchExecutionRequest['input']) =>
  batchRequestMs(input) - ANSWER_ENDING_MS;

const paidAnswerMs = (
  input: BatchExecutionRequest['input'],
  sessionMs: number,
) =>
  requiresAgentLimits(input)
    ? Math.min(
        answerMs(input),
        sessionMs - BATCH_SESSION_DEFAULTS.operationMs - ANSWER_ENDING_MS,
      )
    : 0;

export function answerEnding(halt: AbortSignal | undefined, ms: number) {
  if (ms <= 0) return { halt, close() {} };
  const ended = new AbortController();
  const timer = setTimeout(
    () => ended.abort(new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT)),
    ms,
  );
  return {
    halt: halt ? AbortSignal.any([halt, ended.signal]) : ended.signal,
    close: () => clearTimeout(timer),
  };
}

export const outOfTime = (halt: AbortSignal | undefined) =>
  halt?.reason instanceof BatchChannelError ? halt.reason : undefined;

export const paidEnding = (
  halt: AbortSignal | undefined,
  input: BatchExecutionRequest['input'],
  sessionMs: number,
) => answerEnding(halt, paidAnswerMs(input, sessionMs));
