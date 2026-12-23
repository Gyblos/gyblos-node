// Schedules bounded public announcements with injected transport; never infers, pays or reserves capacity.
// Shutdown disables local snapshots first, then attempts one higher withdrawal; expiry covers failed delivery.
import { NODE_ENVIRONMENT, SELLER_DISCOVERY } from '@gyblos/config';
import {
  DiscoveryError,
  publishRecord,
  type DiscoveryErrorCode,
  type PublishRecordInput,
} from '@gyblos/discovery-http';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { controlInteger } from '@gyblos/protocol/control-validation';
import { sellerVersionProof } from '@gyblos/protocol/seller-version';
import type { Signer } from '@gyblos/protocol/signing';

import {
  NODE_ERROR_CODES,
  SELLER_PUBLICATION_STATES,
  type SellerPublicationState,
} from './constants';
import type { SellerPublicRecords } from './public-records';

export async function publishSellerRecord(
  input: Omit<PublishRecordInput, 'versionProof'>,
  environment: Readonly<Record<string, string | undefined>>,
  signer: Signer,
) {
  // Version metadata is optional. A signer failure must not hide an already signed presence.
  const versionProof = await sellerVersionProof(
    input.record,
    environment[NODE_ENVIRONMENT.version],
    signer,
  ).catch(() => undefined);
  return publishRecord({ ...input, versionProof });
}

export interface SellerPublisherOptions {
  records: SellerPublicRecords;
  publish: (record: SignedPublicV2, signal: AbortSignal) => Promise<void>;
  canPublish: () => boolean;
  now?: () => number;
  tickMs?: number;
  retryMs?: number;
  // Called when the last publication error changes: its static code, or null once publishing works again.
  onError?: (code: SellerPublicationError | null) => void;
}
export type SellerPublicationError =
  DiscoveryErrorCode | typeof NODE_ERROR_CODES.DISCOVERY_PUBLISH_FAILED;
function wait(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}
class SellerPublisher {
  private readonly controller = new AbortController();
  private readonly now: () => number;
  private readonly tickMs: number;
  private readonly retryMs: number;
  private operation: Promise<unknown> = Promise.resolve();
  private loop: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;
  private sent: SignedPublicV2 | undefined;
  private forceCatalog = false;
  private failures = 0;
  private retryAt = 0;
  private status: SellerPublicationState = SELLER_PUBLICATION_STATES.IDLE;
  private lastError: SellerPublicationError | null = null;
  constructor(private readonly options: SellerPublisherOptions) {
    this.now = options.now ?? Date.now;
    this.tickMs = controlInteger(
      options.tickMs ?? SELLER_DISCOVERY.tickMs,
      1,
      SELLER_DISCOVERY.maxRetryMs,
    );
    this.retryMs = controlInteger(
      options.retryMs ?? SELLER_DISCOVERY.retryMs,
      1,
      SELLER_DISCOVERY.maxRetryMs,
    );
  }
  health() {
    return {
      status: this.status,
      failures: this.failures,
      lastError: this.lastError,
    };
  }
  private setError(code: SellerPublicationError | null) {
    if (code === this.lastError) return;
    this.lastError = code;
    // Shutdown failures are not reported: the seller is going away and its status is no longer ready.
    if (!this.stopped) this.options.onError?.(code);
  }
  private failure(error?: unknown) {
    this.failures++;
    this.setError(
      error instanceof DiscoveryError
        ? error.code
        : NODE_ERROR_CODES.DISCOVERY_PUBLISH_FAILED,
    );
    this.status = SELLER_PUBLICATION_STATES.DEGRADED;
    // Saturate the exponent as well as the delay, even after very long outages.
    const exponent = Math.min(
      this.failures - 1,
      Math.ceil(Math.log2(SELLER_DISCOVERY.maxRetryMs / this.retryMs)),
    );
    this.retryAt =
      this.now() +
      Math.min(this.retryMs * 2 ** exponent, SELLER_DISCOVERY.maxRetryMs);
    this.forceCatalog = true;
  }
  private async step() {
    if (this.stopped) return false;
    try {
      if (!this.options.canPublish()) {
        const withdrawal = await this.options.records.withdraw();
        this.sent = undefined;
        if (withdrawal)
          await this.options.publish(withdrawal, this.controller.signal);
        this.status = this.lastError
          ? SELLER_PUBLICATION_STATES.DEGRADED
          : SELLER_PUBLICATION_STATES.IDLE;
        return false;
      }
      if (this.now() < this.retryAt) return false;
      const catalog = await this.options.records.refresh(this.forceCatalog);
      if (catalog !== this.sent) {
        await this.options.publish(catalog, this.controller.signal);
        if (this.stopped) return false;
        this.sent = catalog;
      }
      const presence = await this.options.records.presence(
        this.controller.signal,
      );
      if (this.stopped) return false;
      await this.options.publish(presence, this.controller.signal);
      if (this.stopped) return false;
      this.forceCatalog = false;
      this.failures = 0;
      this.retryAt = 0;
      this.setError(null);
      this.status = SELLER_PUBLICATION_STATES.RUNNING;
      return true;
    } catch (error) {
      if (!this.stopped) this.failure(error);
      return false;
    }
  }
  tick(): Promise<boolean> {
    const result = this.operation.then(() => this.step());
    this.operation = result;
    return result;
  }
  async resume() {
    if (this.loop && !this.sent && this.options.canPublish()) await this.tick();
  }
  start() {
    if (this.loop || this.stopped) return;
    this.loop = (async () => {
      while (!this.stopped) {
        await this.tick();
        await wait(this.tickMs, this.controller.signal);
      }
    })();
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    // Invalidate quotes before waiting for a slow/in-flight publication to cancel.
    const retiring = this.options.records.withdraw().catch((error) => {
      this.failure(error);
      return undefined;
    });
    this.controller.abort();
    this.stopping = (async () => {
      await this.operation;
      await this.loop;
      const withdrawal = await retiring;
      if (withdrawal) {
        try {
          await this.options.publish(
            withdrawal,
            AbortSignal.timeout(SELLER_DISCOVERY.requestMs),
          );
        } catch (error) {
          this.failure(error);
        }
      }
      this.status = SELLER_PUBLICATION_STATES.STOPPED;
    })();
    return this.stopping;
  }
}
export function createSellerPublisher(options: SellerPublisherOptions) {
  return new SellerPublisher(options);
}
