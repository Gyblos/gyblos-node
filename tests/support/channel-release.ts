import assert from 'node:assert/strict';

import { executeWelcome } from '@gyblos/buyer/welcome-execution';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { fetchSellers, publishRecord } from '@gyblos/discovery-http';
import { createSellerFreeExecution } from '@gyblos/node/free-execution';
import { createSellerFreeOffers } from '@gyblos/node/free-offers';
import {
  buildOfferQuery,
  controlRequestDigest,
  parseOfferQuery,
} from '@gyblos/protocol/control-requests';
import {
  buildFreeExecutionRequest,
  matchFreeExecutionResponse,
  type FreeExecutionRequest,
  type FreeExecutionResult,
} from '@gyblos/protocol/free-execution';
import {
  encodeFreeExecutionRequest,
  encodeFreeExecutionResponse,
  FreeExecutionResponseReader,
} from '@gyblos/protocol/free-execution-framing';
import {
  createFreeStreamVerifier,
  decodeFreeStreamEvent,
} from '@gyblos/protocol/free-stream';
import {
  baseProfileSelection,
  catalogDigestV2,
  signPublicV2,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';
import {
  serveFreeExecutionStream,
  type FreeExecutionService,
} from '@gyblos/transport-iroh/free-server';

import { current, sourcePeer } from './channel-beta';

export const candidate = {
  ...current,
  createFreeStreamVerifier,
  decodeFreeStreamEvent,
  serveFreeExecutionStream,
  executeWelcome,
  acceptControlQuote,
  createControlQuote,
  fetchSellers,
  publishRecord,
  createSellerFreeExecution,
  createSellerFreeOffers,
  buildOfferQuery,
  controlRequestDigest,
  parseOfferQuery,
  buildFreeExecutionRequest,
  matchFreeExecutionResponse,
  encodeFreeExecutionRequest,
  encodeFreeExecutionResponse,
  FreeExecutionResponseReader,
  baseProfileSelection,
  catalogDigestV2,
  signPublicV2,
  verifyPublicV2,
};

export function releasedPeer(version: 'beta21' | 'beta22') {
  return sourcePeer(
    version,
    candidate,
    `
    export { executeWelcome } from '@gyblos/buyer/welcome-execution';
    export { acceptControlQuote, createControlQuote } from '@gyblos/core/control-quotes';
    export { fetchSellers, publishRecord } from '@gyblos/discovery-http';
    export { createSellerFreeExecution } from '@gyblos/node/free-execution';
    export { createSellerFreeOffers } from '@gyblos/node/free-offers';
    export { buildOfferQuery, controlRequestDigest, parseOfferQuery } from '@gyblos/protocol/control-requests';
    export { buildFreeExecutionRequest, matchFreeExecutionResponse } from '@gyblos/protocol/free-execution';
    export { createFreeStreamVerifier, decodeFreeStreamEvent } from '@gyblos/protocol/free-stream';
    export { serveFreeExecutionStream } from '@gyblos/transport-iroh/free-server';
    export { encodeFreeExecutionRequest, encodeFreeExecutionResponse, FreeExecutionResponseReader } from '@gyblos/protocol/free-execution-framing';
    export { baseProfileSelection, catalogDigestV2, signPublicV2, verifyPublicV2 } from '@gyblos/protocol/public-v2';
  `,
  );
}

export async function exchange(
  client: typeof candidate,
  server: typeof candidate,
  service: FreeExecutionService,
  request: FreeExecutionRequest,
  peer: string,
  signal: AbortSignal,
  emit?: (text: string) => Promise<void>,
) {
  const bytes = client.encodeFreeExecutionRequest(request);
  assert.deepEqual(bytes, server.encodeFreeExecutionRequest(request));
  const reader = new client.FreeExecutionResponseReader();
  const verifier = emit && (await client.createFreeStreamVerifier(request));
  let result: FreeExecutionResult | undefined;
  let offset = 0;
  await server.serveFreeExecutionStream(
    {
      recv: {
        async readExact(n) {
          const piece = bytes.slice(offset, offset + n);
          offset += n;
          return [...piece];
        },
        async read() {
          return [];
        },
      },
      send: {
        async writeAll(data) {
          const frame = Uint8Array.from(data);
          if (verifier) {
            const accepted = await verifier.accept(
              client.decodeFreeStreamEvent(frame),
            );
            if (accepted.delta) await emit?.(accepted.delta);
            if (accepted.result) result = accepted.result;
          } else reader.push(frame);
        },
        async finish() {},
      },
    },
    service,
    peer,
    () => assert.fail('unexpected close'),
    signal,
    () => () => {},
    undefined,
    {},
    !!emit,
  );
  assert.equal(offset, bytes.length);
  if (verifier) {
    verifier.finish();
    assert.ok(result);
    return result;
  }
  const response = reader.finish();
  assert.deepEqual(
    server.encodeFreeExecutionResponse(response),
    client.encodeFreeExecutionResponse(response),
  );
  return client.matchFreeExecutionResponse(response, request);
}
