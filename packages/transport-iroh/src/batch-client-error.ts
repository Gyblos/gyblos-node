import {
  BatchChannelError,
  type BatchChannelCode,
} from '@gyblos/protocol/batch-channel';

export class BatchClientError extends BatchChannelError {
  constructor(
    code: BatchChannelCode,
    readonly sent: boolean,
    remote = false,
    readonly unreached = false,
  ) {
    super(code, remote);
    this.name = 'BatchClientError';
  }
}

export class UnreachedSeller extends Error {}

export function notReached(cause: unknown): never {
  if (cause instanceof BatchChannelError) throw cause;
  throw new UnreachedSeller('Seller connection failed', { cause });
}
