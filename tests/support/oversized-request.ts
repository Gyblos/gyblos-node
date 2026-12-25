import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';

import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN } from './buyer-http-auth';

export async function sendOversized(url: string, declared: boolean) {
  const bytes = FREE_EXECUTION.requestBytes + 1;
  const call = httpRequest(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${OPERATOR_TOKEN}`,
      ...(declared && { 'content-length': bytes }),
    },
  });
  if (declared) call.flushHeaders();
  else call.write(' '.repeat(bytes));
  const [response] = (await once(call, 'response')) as [IncomingMessage];
  const { error } = JSON.parse(await text(response));
  call.destroy();
  return { status: response.statusCode, error };
}
