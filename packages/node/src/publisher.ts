// Schedules bounded public announcements with injected transport; never infers, pays or reserves capacity.
// Shutdown disables local snapshots first, then attempts one higher withdrawal; expiry covers failed delivery.
import {
  DISCOVERY_PUBLISH_QUOTA,
  NODE_ENVIRONMENT,
  SELLER_DISCOVERY,
} from '@gyblos/config';
import {
  DiscoveryError,
  publishRecord,
  type DiscoveryErrorCode,
  type PublishRecordInput,
} from '@gyblos/discovery-http';
import { CONTROL_CODES, PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import {
  ControlError,
  controlInteger,
} from '@gyblos/protocol/control-validation';
import { catalogDigestV2 } from '@gyblos/protocol/public-v2';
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
const PUBLICATIONS = { LISTING: 3, REPEAT: 5 } as const;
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
  private listed = false;
  private announced: string | undefined;
  private published: number[] = [];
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
        this.listed = false;
        if (withdrawal && this.withdraws(withdrawal))
          await this.publish(withdrawal, this.controller.signal);
        this.status = this.lastError
          ? SELLER_PUBLICATION_STATES.DEGRADED
          : SELLER_PUBLICATION_STATES.IDLE;
        return false;
      }
      if (this.now() < this.retryAt) return false;
      const catalog = await this.options.records.refresh(this.forceCatalog);
      if (!this.room(this.listed ? PUBLICATIONS.REPEAT : PUBLICATIONS.LISTING))
        return this.listed;
      if (catalog !== this.sent) {
        this.announced = await catalogDigestV2(catalog.record);
        await this.publish(catalog, this.controller.signal);
        if (this.stopped) return false;
        this.sent = catalog;
      }
      const presence = await this.options.records.presence(
        this.controller.signal,
      );
      if (this.stopped) return false;
      await this.publish(presence, this.controller.signal);
      if (this.stopped) return false;
      this.listed = true;
      this.forceCatalog = false;
      this.failures = 0;
      this.retryAt = 0;
      this.setError(null);
      this.status = SELLER_PUBLICATION_STATES.RUNNING;
      return true;
    } catch (error) {
      this.listed = false;
      const busy =
        error instanceof ControlError && error.code === CONTROL_CODES.BUSY;
      if (!this.stopped && !busy) this.failure(error);
      return false;
    }
  }
  private publish(record: SignedPublicV2, signal: AbortSignal) {
    this.published.push(this.now());
    return this.options.publish(record, signal);
  }
  private room(records: number) {
    const now = this.now();
    this.published = this.published.filter(
      (at) => at <= now && at > now - DISCOVERY_PUBLISH_QUOTA.windowMs,
    );
    return this.published.length + records <= DISCOVERY_PUBLISH_QUOTA.limit;
  }
  private withdraws({ record }: SignedPublicV2) {
    return (
      record.kind === PUBLIC_RECORD_KINDS.WITHDRAWAL &&
      record.catalogDigest === this.announced
    );
  }
  tick(): Promise<boolean> {
    const result = this.operation.then(() => this.step());
    this.operation = result;
    return result;
  }
  async resume() {
    if (this.loop && !this.listed && this.options.canPublish())
      await this.tick();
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
      if (withdrawal && this.withdraws(withdrawal)) {
        try {
          await this.publish(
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
