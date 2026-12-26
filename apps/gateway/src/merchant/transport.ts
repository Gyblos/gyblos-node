import { ERRORS, JSON_TYPE, LIMITS, TOKEN_PREFIX } from '../constants';
import { record } from '../contract';
import {
  checkToken,
  merchantPath,
  REQUEST_BYTES,
  type MerchantPath,
} from './transport-constants';
import { boundedReply } from './transport-stream';

export { MERCHANT_PATHS, type MerchantPath } from './transport-constants';
export { merchantServer } from './transport-server';

function encodeBody(data: unknown) {
  let json: string;
  try {
    if (!record(data)) throw Error(ERRORS.BAD);
    json = JSON.stringify(data);
    if (typeof json !== 'string' || !json.startsWith('{'))
      throw Error(ERRORS.BAD);
  } catch {
    throw Error(ERRORS.BAD);
  }
  if (Buffer.byteLength(json) > REQUEST_BYTES) throw Error(ERRORS.TOO_LARGE);
  return json;
}

export function merchantClient(
  { origin, token }: { origin: string; token: string },
  fetchImpl: typeof fetch = fetch,
) {
  checkToken(token);
  if (
    typeof origin !== 'string' ||
    !origin.startsWith('https://') ||
    !URL.canParse(origin) ||
    new URL(origin).origin !== origin
  )
    throw Error(ERRORS.CONFIG);
  return async (path: MerchantPath, data: unknown, signal: AbortSignal) => {
    if (!merchantPath(path)) throw Error(ERRORS.BAD);
    if (signal.aborted) throw Error(ERRORS.UPSTREAM);
    const body = encodeBody(data);
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(LIMITS.cliTimeout),
    ]);
    try {
      const response = await fetchImpl(
        new Request(origin + path, {
          method: 'POST',
          headers: {
            'content-type': JSON_TYPE,
            authorization: TOKEN_PREFIX + token,
          },
          body,
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          signal: deadline,
        }),
      );
      return boundedReply(response, path, deadline);
    } catch {
      throw Error(ERRORS.UPSTREAM);
    }
  };
}
