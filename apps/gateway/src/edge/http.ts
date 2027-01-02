import { ERRORS, JSON_TYPE, LIMITS, STATUS, type Failure } from '../constants';
import { limitedText, parseJson, record } from '../contract';

export class Rejection extends Error {
  constructor(
    readonly code: Failure,
    readonly status: number,
  ) {
    super(code);
  }
}
export function reject(
  code: Failure = ERRORS.BAD,
  status: number = STATUS.BAD,
): never {
  throw new Rejection(code, status);
}
export function problem(code: Failure, status: number) {
  return Response.json(
    { error: { message: code, type: 'gateway_error', code } },
    { status, headers: { 'x-should-retry': 'false' } },
  );
}
export async function payload(request: Request, max: number = LIMITS.console) {
  if (
    request.headers.get('content-type')?.split(';')[0]?.toLowerCase() !==
    JSON_TYPE
  )
    reject(ERRORS.BAD, STATUS.UNSUPPORTED);
  const data = parseJson(await limitedText(request, max));
  if (!record(data)) return reject();
  return data;
}
export function responseError(error: unknown) {
  if (error instanceof Rejection) return problem(error.code, error.status);
  if (error instanceof Error && error.message === ERRORS.TOO_LARGE)
    return problem(ERRORS.TOO_LARGE, STATUS.SIZE);
  if (error instanceof Error && error.message === ERRORS.BAD)
    return problem(ERRORS.BAD, STATUS.BAD);
  return problem(ERRORS.FAILED, STATUS.SERVER);
}
