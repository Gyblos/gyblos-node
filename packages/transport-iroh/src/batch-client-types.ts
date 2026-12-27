// Structural native Iroh ports for reusable sessions and deterministic stream tests.
import type {
  BatchChannelRequest,
  BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import type { BuyerConnection as Connection } from '@gyblos/protocol/peer';

import type { ControlStream } from './control-io';
import type { DispatchPath } from './types';

export interface BatchDestination {
  id(): { toString(): string };
  relayUrl(): string | null;
}
export type BatchTarget<Remote extends BatchDestination> =
  Remote | ((signal: AbortSignal) => Promise<Remote>);
export interface BatchConnection extends Pick<Connection, 'close' | 'paths'> {
  remoteId(): { toString(): string };
  openBi(): Promise<ControlStream>;
  closed(): Promise<unknown>;
}
export interface BatchEndpoint<Remote extends BatchDestination> {
  id(): { toString(): string };
  connect(remote: Remote, alpn: number[]): Promise<BatchConnection>;
}

export interface BatchClientOptions {
  blocks?: boolean;
  onProgress?(request: BatchExecutionRequest): void;
  beforeExecute?(request: BatchExecutionRequest, path: DispatchPath): void;
  beforeDispatch?(request: BatchChannelRequest): void;
  now?: () => number;
  requestMs?: number;
  operationMs?: number;
  openMs?: number;
  relayOnly?: boolean;
  relayAllowed?: (origin: string) => boolean;
}
