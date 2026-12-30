// Validates session replies and correlation; a remote error or snapshot is never chain settlement proof.
import {
  batchChannelDigest,
  batchSessionRequest,
} from './batch-channel-request';
import { batchTerms } from './batch-channel-terms';
import type {
  BatchChannelRequest,
  BatchChannelResponse,
} from './batch-channel-types';
import {
  batchBill,
  batchBoundary,
  batchFail,
  batchRefusal,
  batchSnapshot,
} from './batch-channel-validation';
import { BATCH_CHANNEL, BATCH_METHODS } from './batch/constants';
import { canonicalJson } from './canonical';
import { REASONING_LEVELS } from './constants';
import {
  controlAddress,
  controlAtomic,
  controlHex,
  controlObject,
} from './control-validation';
import { parseExecutionResult } from './execution-wire';
import { PAYMENT_SESSION, SESSION_CODES } from './payment-session';
import { cacheUsageEnabled } from './pricing-v2';
import { checkToolCalls } from './tools';

function parsedResult(
  value: unknown,
  request: BatchChannelRequest,
  expectedReservedAtomic: string,
) {
  if (request.method === BATCH_METHODS.PREPARE) {
    const row = controlObject(value, ['terms']);
    return { terms: batchTerms(row.terms) };
  }
  if (request.method === BATCH_METHODS.EXECUTE) {
    const row = controlObject(value, ['value', 'bill']);
    const result = parseExecutionResult(row.value, {
      cacheUsage: cacheUsageEnabled(request.params.quote.offer),
      reasoning: request.params.quote.offer.reasoning !== REASONING_LEVELS.OFF,
    });
    checkToolCalls(request.params.input, result.toolCalls);
    const bill = batchBill(row.bill);
    if (
      bill.requestId !== request.params.requestId ||
      bill.maxAtomic !== request.params.quote.offer.maxAtomic ||
      result.usage.outputTokens > request.params.input.maxTokens ||
      result.usage.inputTokens + result.usage.outputTokens >
        request.params.quote.offer.model.contextTokens
    )
      return batchFail(SESSION_CODES.BINDING);
    return { value: result, bill };
  }
  if (request.method === BATCH_METHODS.CLOSE) {
    const row = controlObject(value, ['settlement']);
    const settled = controlObject(row.settlement, [
      'channelId',
      'chargedAtomic',
      'refundedAtomic',
      'transaction',
    ]);
    if (
      settled.channelId !== request.params.channelId ||
      typeof settled.transaction !== 'string' ||
      !BATCH_CHANNEL.transactionIdentifier.test(settled.transaction)
    )
      return batchFail(SESSION_CODES.BINDING);
    return {
      settlement: {
        channelId: controlAddress(settled.channelId),
        chargedAtomic: controlAtomic(settled.chargedAtomic),
        refundedAtomic: controlAtomic(settled.refundedAtomic),
        transaction: settled.transaction,
      },
    };
  }
  return snapshotResult(request, value, expectedReservedAtomic);
}
function snapshotResult(
  request: BatchChannelRequest,
  value: unknown,
  expectedReservedAtomic: string,
) {
  const absentRequestId =
    request.method === BATCH_METHODS.SNAPSHOT
      ? request.params.absentRequestId
      : undefined;
  const released =
    absentRequestId &&
    value !== null &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'releasedDigest');
  const row = controlObject(value, [
    'snapshot',
    ...(absentRequestId ? ['absentRequestId'] : []),
    ...(released ? ['releasedDigest'] : []),
  ]);
  const snapshot = batchSnapshot(row.snapshot);
  const channel =
    request.method === BATCH_METHODS.APPROVE
      ? request.params.voucher.channelId
      : request.method === BATCH_METHODS.SNAPSHOT
        ? request.params.channelId
        : undefined;
  if (channel && snapshot.channelId !== channel)
    return batchFail(SESSION_CODES.BINDING);
  if (
    request.method === BATCH_METHODS.APPROVE &&
    (snapshot.cumulativeAtomic !== request.params.voucher.maxClaimableAmount ||
      snapshot.reservedAtomic !== expectedReservedAtomic)
  )
    return batchFail(SESSION_CODES.BINDING);
  if (absentRequestId) {
    if (row.absentRequestId !== absentRequestId)
      return batchFail(SESSION_CODES.BINDING);
    return {
      snapshot,
      absentRequestId,
      ...(released && {
        releasedDigest: controlHex(
          row.releasedDigest,
          PAYMENT_SESSION.digestBytes,
        ),
      }),
    };
  }
  return { snapshot };
}
export async function batchChannelResponse(
  request: BatchChannelRequest,
  value: unknown,
  expectedReservedAtomic = '0',
): Promise<BatchChannelResponse> {
  const header = {
    version: BATCH_CHANNEL.version,
    requestId: request.requestId,
    requestDigest: await batchChannelDigest(request),
  };
  return batchBoundary(() => ({
    ...header,
    result: parsedResult(value, request, expectedReservedAtomic),
  }));
}
export async function matchBatchChannelResponse(
  value: unknown,
  request: BatchChannelRequest,
  expectedReservedAtomic = '0',
): Promise<BatchChannelResponse> {
  const row = batchBoundary(() =>
    controlObject(value, [
      'version',
      'requestId',
      'requestDigest',
      ...(value && typeof value === 'object' && Object.hasOwn(value, 'error')
        ? ['error']
        : ['result']),
    ]),
  );
  if (
    row.version !== BATCH_CHANNEL.version ||
    row.requestId !== request.requestId ||
    row.requestDigest !== (await batchChannelDigest(request))
  )
    return batchFail(SESSION_CODES.BINDING);
  if (row.error !== undefined) {
    return batchRefusal(row.error);
  }
  const response = await batchChannelResponse(
    request,
    row.result,
    expectedReservedAtomic,
  );
  if (
    response.result &&
    'bill' in response.result &&
    request.method === BATCH_METHODS.EXECUTE &&
    response.result.bill.requestDigest !==
      (await batchSessionRequest(request.params)).requestDigest
  )
    return batchFail(SESSION_CODES.BINDING);
  batchBoundary(() =>
    controlHex(row.requestDigest, PAYMENT_SESSION.digestBytes),
  );
  if (
    new TextEncoder().encode(canonicalJson(response)).length >
    BATCH_CHANNEL.responseBytes
  )
    return batchFail(SESSION_CODES.LIMIT);
  return response;
}
