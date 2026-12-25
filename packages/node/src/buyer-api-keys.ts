// Durable delegated-key authority for local buyer APIs. It never constructs payments or keeps content.
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import {
  buyerKeyCeiling,
  permitsBuyerKeyReservation,
} from '@gyblos/core/buyer-key-budget';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  buyerKeyFail,
  parseBuyerKeyScope,
  type BuyerApiKeysSnapshot,
  type BuyerKeyCharge,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  ActiveKeyQuestions,
  bindKeyExecution,
  BuyerKeyLimitError,
  buyerKeyReviewQueue,
  buyerKeyState,
  keyReservation,
  keysSnapshot,
  parseCompletedKey,
  provenKeyCharge,
  unusedKey,
  withReservation,
  type BuyerApiKeyFiles,
  type BuyerApiKeyQuote,
  type BuyerKeyState,
  type ConfirmKeyCharge,
  type KeyFollowUp,
} from './buyer-api-key-state';
import {
  BUYER_KEY_LEDGER_DIAGNOSTICS,
  BUYER_PAYMENT_REVIEW,
} from './constants';

const digest = (value: string) => createHash('sha256').update(value).digest();
export {
  BuyerKeyLimitError,
  type BuyerApiKeyFiles,
  type BuyerApiKeyQuote,
  type ConfirmKeyCharge,
  type FollowedKeys,
  type KeyFollowUp,
} from './buyer-api-key-state';
export class BuyerApiKeys {
  private nextReviewAt = 0;
  private proof?: Promise<void>;
  private readonly checked = new Set<string>();
  private readonly earlier: ReadonlySet<string>;
  private failed = false;
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly active = new ActiveKeyQuestions();
  private readonly diagnostics;
  constructor(
    private state: BuyerKeyState,
    private readonly files: BuyerApiKeyFiles,
    private readonly confirmCharge?: ConfirmKeyCharge,
    sink?: DiagnosticSink,
    private readonly reviewOnRequest = false,
    private readonly followUp?: KeyFollowUp,
  ) {
    this.earlier = new Set(state.pending.map((item) => item.id));
    const catalog = BUYER_KEY_LEDGER_DIAGNOSTICS;
    this.diagnostics = createDiagnostics({
      component: catalog.component,
      operation: catalog.operation,
      phases: [catalog.phase],
      codes: [catalog.code],
      sink,
    });
  }
  private serial<T>(work: () => Promise<T>) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  writable() {
    if (this.failed || this.closed) buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  }
  private inReview(sellerNodeId?: string) {
    return this.reviewable().some(
      (item) => (sellerNodeId ?? item.sellerNodeId) === item.sellerNodeId,
    );
  }
  assertReady(sellerNodeId?: string) {
    this.writable();
    if (this.inReview(sellerNodeId)) buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  }
  blocked(sellerNodeId?: string) {
    return this.serial(
      async () => this.closed || this.failed || this.inReview(sellerNodeId),
    );
  }
  private async save(next: BuyerKeyState) {
    this.writable();
    try {
      await this.files.write(JSON.stringify(next));
      this.state = next;
    } catch {
      this.failed = true;
      const { phase, code } = BUYER_KEY_LEDGER_DIAGNOSTICS;
      this.diagnostics.start().report({ phase, code });
      return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
    }
  }
  private key(id: string) {
    const key = this.state.keys.find((entry) => entry.id === id);
    if (!key) return buyerKeyFail(BUYER_KEY_CODES.UNAUTHORIZED);
    return key;
  }
  authenticate(secret: string | undefined) {
    if (this.closed || !secret || !BUYER_API_KEYS.TOKEN_PATTERN.test(secret))
      return undefined;
    const supplied = digest(secret);
    return this.state.keys.find(
      (key) =>
        !key.revoked &&
        timingSafeEqual(supplied, Buffer.from(key.digest, 'hex')),
    )?.id;
  }
  freeOnly(keyId: string): boolean {
    const key = this.state.keys.find((entry) => entry.id === keyId);
    return !key || key.revoked || key.limitAtomic === '0';
  }
  snapshot(): Promise<BuyerApiKeysSnapshot> {
    return this.serial(async () =>
      keysSnapshot(this.state, this.inReview(), this.closed || this.failed),
    );
  }
  create(name: string, limitAtomic: string) {
    return this.serial(async () => {
      this.writable();
      if (
        !buyerAtomic(limitAtomic) ||
        !name.trim() ||
        name.length > BUYER_API_KEYS.MAX_NAME
      )
        return buyerKeyFail();
      if (this.state.keys.length >= BUYER_API_KEYS.MAX_KEYS)
        return buyerKeyFail(BUYER_KEY_CODES.CAPACITY);
      const secret =
        BUYER_API_KEYS.TOKEN_PREFIX +
        randomBytes(BUYER_API_KEYS.TOKEN_BYTES).toString('base64url');
      const id = randomUUID();
      const hint = secret.slice(-BUYER_API_KEYS.HINT_LENGTH);
      const summary = unusedKey(id, name.trim(), limitAtomic, hint);
      await this.save({
        ...this.state,
        keys: [
          ...this.state.keys,
          { ...summary, digest: digest(secret).toString('hex') },
        ],
      });
      return { id, secret };
    });
  }
  revoke(id: string) {
    return this.serial(async () => {
      this.writable();
      this.key(id);
      await this.save({
        ...this.state,
        keys: this.state.keys.map((key) =>
          key.id === id ? { ...key, revoked: true } : key,
        ),
      });
      for (const pending of this.state.pending)
        if (pending.keyId === id) this.active.get(pending.id)?.abort();
    });
  }
  private reserve(
    id: string,
    keyId: string,
    quote: BuyerApiKeyQuote,
    controller: AbortController,
  ) {
    return this.serial(async () => {
      this.assertReady(quote.sellerNodeId);
      const key = this.key(keyId);
      if (key.revoked || controller.signal.aborted)
        return buyerKeyFail(BUYER_KEY_CODES.REVOKED);
      if (this.state.pending.some((item) => item.id === id))
        return buyerKeyFail();
      if (this.state.pending.length >= BUYER_API_KEYS.MAX_KEYS)
        return buyerKeyFail(BUYER_KEY_CODES.CAPACITY);
      const pending = keyReservation(quote, id, keyId);
      if (
        !permitsBuyerKeyReservation(
          key.limitAtomic,
          key.spentAtomic,
          key.reservedAtomic,
          pending.maxAtomic,
        )
      )
        throw new BuyerKeyLimitError(
          this.active.returning(key, this.state.pending, pending.maxAtomic),
        );
      this.active.set(id, controller);
      await this.save(withReservation(this.state, pending));
    });
  }
  private complete(id: string, charge: string, kind: BuyerKeyCharge) {
    return this.serial(() => this.finish(id, charge, kind));
  }
  private async finish(id: string, charge: string, kind: BuyerKeyCharge) {
    this.writable();
    const pending = this.state.pending.find((entry) => entry.id === id);
    if (
      !pending ||
      !buyerAtomic(charge) ||
      BigInt(charge) > BigInt(pending.maxAtomic) ||
      !Object.values(BUYER_KEY_CHARGE).includes(kind)
    )
      return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
    await this.save({
      ...this.state,
      keys: this.state.keys.map((key) =>
        key.id === pending.keyId
          ? parseCompletedKey(key, pending.maxAtomic, charge, kind)
          : key,
      ),
      pending: this.state.pending.filter((entry) => entry.id !== id),
    });
    this.active.delete(id);
    this.checked.delete(id);
  }
  reconcileAbandoned(manual = false) {
    if (!this.proof)
      this.proof = this.recoverCharge(manual).finally(() => {
        this.proof = undefined;
        this.followUp?.schedule(this);
      });
    return this.proof;
  }
  reviewable() {
    return this.state.pending.filter((item) => !this.active.has(item.id));
  }
  awaited() {
    return this.state.pending.map((item) => item.requestId);
  }
  private async recoverCharge(manual: boolean) {
    const prove = this.confirmCharge;
    if (!prove || this.closed) return;
    const queue = buyerKeyReviewQueue(
      this.state.pending,
      this.active,
      this.checked,
      manual ||
        (this.reviewOnRequest && performance.now() >= this.nextReviewAt),
    );
    if (queue.length && this.reviewOnRequest)
      this.nextReviewAt =
        performance.now() + BUYER_PAYMENT_REVIEW.offsetsMs.at(-1)!;
    const deadline = AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs);
    const review = async () => {
      while (!deadline.aborted && !this.closed) {
        const item = queue.shift();
        if (!item) return;
        this.checked.add(item.id);
        const charge = await provenKeyCharge(
          prove,
          item,
          this.state.scope,
          deadline,
          this.earlier.has(item.id),
        );
        if (charge === undefined) continue;
        await this.serial(async () => {
          if (
            !this.closed &&
            !this.active.has(item.id) &&
            this.state.pending.includes(item)
          )
            await this.finish(item.id, charge, BUYER_KEY_CHARGE.SETTLED);
        });
      }
    };
    const workers = Math.min(queue.length, BUYER_PAYMENT_REVIEW.concurrency);
    await Promise.all(Array.from({ length: workers }, review));
  }

  operation(keyId: string) {
    this.writable();
    if (this.key(keyId).revoked) return buyerKeyFail(BUYER_KEY_CODES.REVOKED);
    const id = randomUUID();
    const controller = new AbortController();
    let finished = false;
    let reserved = false;
    let maximum: string | undefined;
    let freeing: Promise<void> | undefined;
    let returned: Promise<void> | undefined;
    const most = (configured = this.key(keyId).limitAtomic) => {
      this.writable();
      const key = this.key(keyId);
      if (key.revoked || controller.signal.aborted)
        return buyerKeyFail(BUYER_KEY_CODES.REVOKED);
      const { limitAtomic: limit, spentAtomic, reservedAtomic } = key;
      return (
        buyerKeyCeiling(limit, spentAtomic, reservedAtomic, configured) ??
        buyerKeyFail(BUYER_KEY_CODES.REVIEW)
      );
    };
    return {
      keyId,
      signal: controller.signal,
      reserved: () => reserved,
      completed: () => finished,
      maximum: () => maximum,
      returned: () => returned,
      ceiling: (configured: string) => {
        const amount = most(configured);
        const pending = amount === configured ? [] : this.state.pending;
        returned = this.active.returning(this.key(keyId), pending);
        return amount;
      },
      left: () => most(),
      reserve: async (quote: BuyerApiKeyQuote) => {
        if (finished || reserved) return buyerKeyFail();
        if (this.inReview(quote.sellerNodeId)) await this.reconcileAbandoned();
        await this.reserve(id, keyId, quote, controller);
        freeing = undefined;
        reserved = true;
        maximum = quote.maxAtomic;
      },
      bindExecution: (requestId: string, executionDigest: string) =>
        this.serial(async () => {
          this.writable();
          const pending = bindKeyExecution(
            this.state.pending,
            id,
            keyId,
            requestId,
            executionDigest,
            controller.signal,
          );
          await this.save({ ...this.state, pending });
        }),
      complete: async (charge: string, kind: BuyerKeyCharge) => {
        if (finished || !reserved) return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
        await this.complete(id, charge, kind);
        finished = true;
        reserved = false;
      },
      // Only composition with authoritative proof of no financial obligation may release this.
      releaseUnsent: async () => {
        if (finished || !reserved) return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
        freeing ??= this.complete(id, '0', BUYER_KEY_CHARGE.SETTLED);
        await freeing;
        reserved = false;
        maximum = undefined;
      },
      abandon: () => {
        this.active.delete(id);
        if (reserved && !finished && !this.closed)
          void this.reconcileAbandoned().catch(() => {});
      },
    };
  }
  async close() {
    this.closed = true;
    this.followUp?.stop();
    for (const controller of this.active.values()) controller.abort();
    await this.queue;
    await this.files.close?.();
  }
}
export type BuyerApiKeyOperation = ReturnType<BuyerApiKeys['operation']>;
export async function createBuyerApiKeys(options: {
  files: BuyerApiKeyFiles;
  scope: BuyerKeyScope;
  confirmCharge?: ConfirmKeyCharge;
  diagnostics?: DiagnosticSink;
  reviewOnRequest?: boolean;
  followUp?: KeyFollowUp;
}) {
  const scope = parseBuyerKeyScope(options.scope);
  return new BuyerApiKeys(
    buyerKeyState(await options.files.read(), scope),
    options.files,
    options.confirmCharge,
    options.diagnostics,
    options.reviewOnRequest,
    options.followUp,
  );
}
