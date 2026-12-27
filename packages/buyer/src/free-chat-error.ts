// The local chat endpoint's refusals. `param` names the offending request field (an unsupported one only
// when it looks like a plain field name) and `detail` is fixed text or operator-configured values; neither
// carries the prompt.
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { FREE_BUYER_CODES, type FreeBuyerCode } from './constants';

export class FreeBuyerError extends Error {
  constructor(
    readonly code: FreeBuyerCode,
    readonly param: string | null = null,
    readonly detail?: string,
  ) {
    super(code);
    this.name = 'FreeBuyerError';
  }
}
export const invalidChat = (param: string | null, detail: string) =>
  new FreeBuyerError(FREE_BUYER_CODES.INVALID, param, detail);

export const conversationTooLong = () =>
  new FreeClientError(FREE_EXECUTION_CODES.LIMIT, false);

export class AfterFreeDispatch extends Error {
  constructor(readonly subsequent: unknown) {
    super();
  }
}

export class OversizedRequest extends FreeBuyerError {
  constructor() {
    super(FREE_BUYER_CODES.TOO_LARGE);
  }
}

export class UnsentAdmissionTimeout extends FreeBuyerError {
  constructor() {
    super(FREE_BUYER_CODES.TIMEOUT);
  }
}
