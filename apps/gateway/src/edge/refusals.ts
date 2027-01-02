import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';

import { ERRORS, LIMITS, STATUS } from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { problem } from './http';

export function failure(status: number, internal: boolean) {
  switch (status) {
    case STATUS.AUTH:
      return internal
        ? problem(ERRORS.LOGIN, STATUS.DOWN)
        : problem(ERRORS.PROVIDER, STATUS.PROVIDER);
    case STATUS.BAD:
    case STATUS.UNPROCESSABLE:
      return problem(ERRORS.BAD, status);
    case STATUS.MISSING:
      return problem(ERRORS.MODEL, status);
    case STATUS.BUSY:
      return problem(internal ? ERRORS.RATE : ERRORS.PROVIDER_RATE, status);
    case STATUS.FUNDS:
      return problem(internal ? ERRORS.CREDIT : ERRORS.PROVIDER, status);
    case STATUS.TIMEOUT:
      return problem(ERRORS.UNAVAILABLE, status);
    default:
      return problem(
        internal ? ERRORS.UNAVAILABLE : ERRORS.PROVIDER,
        internal ? STATUS.DOWN : STATUS.PROVIDER,
      );
  }
}
export async function refusal(reply: Response, internal: boolean) {
  if (internal && reply.status === STATUS.DOWN) {
    const detail = parseJson(await limitedText(reply, LIMITS.console));
    const code =
      record(detail) && record(detail.error) ? detail.error.code : undefined;
    if (
      code === FREE_EXECUTION_CODES.DAILY_CAP ||
      code === FREE_EXECUTION_CODES.BUYER_CAP
    )
      return problem(ERRORS.SELLER_LIMIT, STATUS.BUSY);
  } else {
    await reply.body?.cancel().catch(() => {});
  }
  return failure(reply.status, internal);
}

export function cut(request: Request, error: unknown) {
  return (
    request.signal.aborted &&
    error instanceof Error &&
    error.message === ERRORS.UPSTREAM
  );
}
