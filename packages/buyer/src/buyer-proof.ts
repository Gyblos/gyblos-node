import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import { acceptLoopbackHost } from '@gyblos/runtime/loopback-host';

const BUYER_PROOF = {
  challengeHeader: 'x-gyblos-buyer-challenge',
  proofHeader: 'x-gyblos-buyer-proof',
  domain: 'gyblos-buyer-proof-v1',
  challengeBytes: 32,
  challenge: /^[A-Za-z0-9_-]{43}$/,
} as const;

function proofOf(token: string, port: number, challenge: string) {
  return createHmac('sha256', token)
    .update(`${BUYER_PROOF.domain}:${port}:${challenge}`)
    .digest();
}

export function answerBuyerChallenge(
  token: string | undefined,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const challenge = request.headers[BUYER_PROOF.challengeHeader];
  const port = request.socket.localPort;
  if (
    token === undefined ||
    port === undefined ||
    typeof challenge !== 'string' ||
    !BUYER_PROOF.challenge.test(challenge)
  )
    return false;
  if (!acceptLoopbackHost(request, response)) return true;
  const proof = proofOf(token, port, challenge).toString('base64url');
  response
    .writeHead(HTTP_STATUS.noContent, { [BUYER_PROOF.proofHeader]: proof })
    .end();
  return true;
}

export async function buyerKnowsToken(
  origin: string,
  token: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  const challenge = randomBytes(BUYER_PROOF.challengeBytes).toString(
    'base64url',
  );
  const response = await request(origin, {
    headers: {
      [BUYER_PROOF.challengeHeader]: challenge,
      connection: 'close',
    },
    redirect: 'error',
    signal,
  });
  await response.body?.cancel();
  const proof = Buffer.from(
    response.headers.get(BUYER_PROOF.proofHeader) ?? '',
    'base64url',
  );
  const expected = proofOf(token, Number(new URL(origin).port), challenge);
  return proof.length === expected.length && timingSafeEqual(proof, expected);
}
