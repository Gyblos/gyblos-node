// Bound each output chunk before delivery and verify the final text.
import { batchFail as fail } from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  batchStreamDeltas,
  type BatchStreamTextEvent,
} from '@gyblos/protocol/batch-stream';
import { ENGINE_ERROR_CODES, FREE_EXECUTION } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import type { FreeMeter } from './free-meter';

function allowanceCheck(meter: FreeMeter, allowance: number) {
  const counter = meter.streamCounter?.();
  return (value: string) => {
    const tokens = counter ? counter.count(value) : meter.streamed(value);
    if (!Number.isSafeInteger(tokens) || tokens < 0)
      return fail(PAID_EXECUTION_CODES.INTERNAL);
    if (tokens > allowance) return fail(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED);
  };
}
function frameDelta(delta: string, outputBytes: number) {
  // Validate each delta once and accumulate its bytes. Re-scanning the whole prefix for every
  // token is quadratic for long answers; the meter still recounts the combined text above.
  try {
    const chunks = batchStreamDeltas(delta);
    const bytes = new TextEncoder().encode(delta).length;
    if (outputBytes + bytes > FREE_EXECUTION.outputBytes)
      throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
    return { chunks, bytes };
  } catch {
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  }
}
export function createBatchStreamOutput(
  meter: FreeMeter,
  allowance: number,
  signal: AbortSignal,
  deliver: (text: string) => Promise<void>,
  checkDeadline: () => void = () => {},
  deliverReasoning?: (text: string) => Promise<void>,
) {
  let text = '';
  let reasoning = '';
  let outputBytes = 0;
  let active = true;
  let inFlight = false;
  let failed = false;
  let failure: unknown;
  const checkAllowance = allowanceCheck(meter, allowance);
  function check() {
    checkDeadline();
    if (signal.aborted || !active) return fail(PAID_EXECUTION_CODES.CANCELLED);
    if (failed) throw failure;
  }
  async function accept(delta: string, event: BatchStreamTextEvent) {
    const reasoned = event === BATCH_STREAM.events.REASONING;
    let entered = false;
    try {
      check();
      if (inFlight) return fail(PAID_EXECUTION_CODES.ENGINE);
      const sink = reasoned ? deliverReasoning : deliver;
      if (!sink) return fail(PAID_EXECUTION_CODES.ENGINE);
      inFlight = true;
      entered = true;
      if (!delta) return;
      checkAllowance(
        reasoned ? reasoning + delta + text : reasoning + text + delta,
      );
      const { chunks, bytes } = frameDelta(delta, outputBytes);
      outputBytes += bytes;
      // Delivery acknowledges a bounded wire chunk, not a whole possibly multi-frame engine delta.
      // A cut on a later frame must retain the earlier acknowledged prefix for settlement.
      for (const chunk of chunks) {
        // BPE counts are not monotonic: an intermediate prefix can cost more than the full delta.
        if (reasoned) {
          const next = reasoning + chunk;
          if (chunks.length > 1) checkAllowance(next + text);
          reasoning = next;
        } else {
          const next = text + chunk;
          if (chunks.length > 1) checkAllowance(reasoning + next);
          text = next;
        }
        await sink(chunk);
        checkDeadline();
        check();
      }
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      if (entered) inFlight = false;
    }
  }
  return {
    delivered: () => ({ text, ...(reasoning ? { reasoning } : {}) }),
    async onText(delta: string) {
      await accept(delta, BATCH_STREAM.events.DELTA);
    },
    async onReasoning(delta: string) {
      await accept(delta, BATCH_STREAM.events.REASONING);
    },
    stop() {
      active = false;
    },
    complete(output: string, thinking = '') {
      check();
      active = false;
      if (inFlight || output !== text || thinking !== reasoning)
        return fail(PAID_EXECUTION_CODES.ENGINE);
    },
  };
}
