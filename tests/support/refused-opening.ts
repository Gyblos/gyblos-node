import { UnsentChannelRequestError } from '@gyblos/node/buyer-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

export const refusedOpening = (error: unknown) =>
  error instanceof UnsentChannelRequestError &&
  error.cause instanceof BatchChannelError &&
  error.cause.remote &&
  error.cause.code === SESSION_CODES.BINDING;
