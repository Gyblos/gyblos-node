// Ordered session-v3 execution events bind live output to the exact RPC; no financial effects or I/O.
import { batchChannelDigest } from './batch-channel-request';
import { matchBatchChannelResponse } from './batch-channel-response';
import type {
  BatchChannelRequest,
  BatchChannelResponse,
} from './batch-channel-types';
import { batchBoundary, batchFail } from './batch-channel-validation';
import { batchInputBoundary } from './batch-input';
import {
  answerBudgetBytes,
  BATCH_CHANNEL,
  BATCH_METHODS,
  BATCH_STREAM,
} from './batch/constants';
import { canonicalJson } from './canonical';
import { CONTROL_LIMITS, FREE_EXECUTION, REASONING_LEVELS } from './constants';
import { ControlFrameReader, encodeControlFrame } from './control-framing';
import {
  controlHex,
  controlInteger,
  controlObject,
} from './control-validation';
import { freeExecutionText } from './free-execution-validation';
import { freeStreamDeltas } from './free-stream';
import { SESSION_CODES } from './payment-session';

export { BATCH_STREAM } from './batch/constants';

export type BatchStreamTextEvent =
  typeof BATCH_STREAM.events.DELTA | typeof BATCH_STREAM.events.REASONING;
interface Header {
  version: typeof BATCH_CHANNEL.version;
  requestId: string;
  requestDigest: string;
  sequence: number;
}
type BatchStreamEvent = Header &
  (
    | { type: typeof BATCH_STREAM.events.PROGRESS }
    | { type: typeof BATCH_STREAM.events.DELTA; text: string }
    | { type: typeof BATCH_STREAM.events.REASONING; text: string }
    | { type: typeof BATCH_STREAM.events.TERMINAL; response: unknown }
  );
function parseBatchStreamEvent(value: unknown): BatchStreamEvent {
  return batchBoundary(() => {
    const type =
      value && typeof value === 'object' && 'type' in value
        ? value.type
        : undefined;
    const textual =
      type === BATCH_STREAM.events.DELTA ||
      type === BATCH_STREAM.events.REASONING;
    const row = controlObject(value, [
      'version',
      'requestId',
      'requestDigest',
      'sequence',
      'type',
      ...(type === BATCH_STREAM.events.PROGRESS
        ? []
        : [textual ? 'text' : 'response']),
    ]);
    if (row.version !== BATCH_CHANNEL.version) return batchFail();
    const header = {
      version: BATCH_CHANNEL.version,
      requestId: controlHex(row.requestId, CONTROL_LIMITS.requestIdBytes),
      requestDigest: controlHex(row.requestDigest),
      sequence: controlInteger(row.sequence, 0, BATCH_STREAM.maxEvents - 1),
    };
    if (row.type === BATCH_STREAM.events.PROGRESS)
      return { ...header, type: row.type };
    if (row.type === BATCH_STREAM.events.DELTA) {
      const text = freeExecutionText(row.text, BATCH_STREAM.deltaBytes);
      if (!text) return batchFail();
      return { ...header, type: BATCH_STREAM.events.DELTA, text };
    }
    if (row.type === BATCH_STREAM.events.REASONING) {
      const text = freeExecutionText(row.text, BATCH_STREAM.deltaBytes);
      if (!text) return batchFail();
      return { ...header, type: BATCH_STREAM.events.REASONING, text };
    }
    if (row.type !== BATCH_STREAM.events.TERMINAL) return batchFail();
    return {
      ...header,
      type: BATCH_STREAM.events.TERMINAL,
      response: row.response,
    };
  });
}
export function encodeBatchStreamEvent(value: unknown) {
  return batchBoundary(() =>
    encodeControlFrame(
      parseBatchStreamEvent(value),
      BATCH_CHANNEL.responseBytes,
    ),
  );
}
export function decodeBatchStreamEvent(bytes: Uint8Array) {
  return batchBoundary(() => {
    const reader = new ControlFrameReader(BATCH_CHANNEL.responseBytes);
    reader.push(bytes);
    return parseBatchStreamEvent(reader.finish());
  });
}
const responseBudget = ({ maxTokens }: { maxTokens: number }) =>
  answerBudgetBytes(BATCH_CHANNEL.responseBytes, maxTokens);

export async function createBatchStreamVerifier(request: BatchChannelRequest) {
  if (request.method !== BATCH_METHODS.EXECUTE) return batchFail();
  const digest = await batchChannelDigest(request);
  const maximumBytes = responseBudget(request.params.input);
  const reasoningAllowed =
    request.params.quote.offer.reasoning !== REASONING_LEVELS.OFF;
  let sequence = 0;
  let text = '';
  let thinking = '';
  let output = 0;
  let bytes = 0;
  let ended = false;
  let failed = false;
  return {
    async accept(value: unknown): Promise<{
      progress?: true;
      delta?: string;
      reasoning?: string;
      terminal?: BatchChannelResponse;
    }> {
      if (ended || failed) return batchFail();
      try {
        const event = parseBatchStreamEvent(value);
        bytes +=
          new TextEncoder().encode(canonicalJson(event)).length +
          CONTROL_LIMITS.prefixBytes;
        if (bytes > maximumBytes) return batchFail(SESSION_CODES.LIMIT);
        if (
          event.sequence !== sequence ||
          event.requestId !== request.requestId ||
          event.requestDigest !== digest
        )
          return batchFail(SESSION_CODES.BINDING);
        sequence++;
        if (event.type === BATCH_STREAM.events.PROGRESS)
          return { progress: true };
        if (event.type === BATCH_STREAM.events.REASONING && !reasoningAllowed)
          return batchFail(SESSION_CODES.BINDING);
        if (
          event.type === BATCH_STREAM.events.DELTA ||
          event.type === BATCH_STREAM.events.REASONING
        ) {
          if (sequence >= BATCH_STREAM.maxEvents)
            return batchFail(SESSION_CODES.LIMIT);
          output += new TextEncoder().encode(event.text).length;
          if (output > FREE_EXECUTION.outputBytes)
            return batchFail(SESSION_CODES.LIMIT);
          if (event.type === BATCH_STREAM.events.REASONING) {
            thinking += event.text;
            return { reasoning: event.text };
          }
          text += event.text;
          return { delta: event.text };
        }
        const terminal = await matchBatchChannelResponse(
          event.response,
          request,
        );
        if (
          !terminal.result ||
          !('value' in terminal.result) ||
          terminal.result.value.text !== text ||
          (terminal.result.value.reasoning ?? '') !== thinking
        )
          return batchFail(SESSION_CODES.BINDING);
        ended = true;
        return { terminal };
      } catch (error) {
        failed = true;
        throw error;
      }
    },
    finish() {
      if (!ended || failed) {
        failed = true;
        return batchFail();
      }
    },
  };
}

export function batchStreamDeltas(text: string): string[] {
  return batchInputBoundary(() => [...freeStreamDeltas(text)]);
}
