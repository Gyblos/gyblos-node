// Versioned duplex checkpoints reuse native cumulative vouchers, not per-block transactions.
import { BATCH_CHANNEL } from './constants';

export const SESSION_BLOCKS = {
  version: 6,
  alpn: 'gyblos/session/6',
  digestDomain: 'gyblos/session-block/v6\n',
  requestDomain: 'gyblos/session-request/v6\n',
  saltBytes: 32,
  unstableTailTokens: 8,
  frameBytes: BATCH_CHANNEL.responseBytes,
  maxBlocks: BATCH_CHANNEL.maxOutputTokens + 1,
} as const;

export const SESSION_BLOCK_KINDS = {
  PROGRESS: 'progress',
  CHECKPOINT: 'checkpoint',
  SEALED: 'sealed',
  APPROVAL: 'approval',
  ACK: 'ack',
  FAILURE: 'failure',
} as const;
