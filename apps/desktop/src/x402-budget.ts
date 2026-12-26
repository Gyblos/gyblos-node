// This permission bounds only chat requests made by this desktop, never other clients of the buyer.
import { randomUUID } from 'node:crypto';

import {
  isOpeningIntent,
  type desktopOpening,
} from '@gyblos/node/desktop-opening';
import { buyerAtomic, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import {
  committedAtomic,
  DESKTOP_X402,
  emptyX402,
  parseX402Summary,
  spendingPolicy,
  x402Id,
  type X402Summary,
} from './x402-model';
import { storedSummary } from './x402-stored';
import {
  answerRecordable,
  chargedSummary,
  parseUncertainCharges,
  uncertainSpending,
  type ObserveCharge,
  type ObservedCharge,
  type UncertainCharge,
} from './x402-uncertain';
import { unchargedSummary } from './x402-uncharged';

interface Files {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
}
interface State {
  version: typeof DESKTOP_X402.VERSION;
  summary: X402Summary;
  pending: string | null;
  openingIntent?: string;
  uncertain: UncertainCharge[];
}
export class LegacyPaymentReview extends Error {}
export class X402Budget {
  private state: State | null = null;
  private failed = false;
  private liveIntent?: string;
  private readonly checking = new Map<string, Promise<boolean>>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly files: Files,
    readonly opening?: ReturnType<typeof desktopOpening>,
  ) {}
  private async release(state: State, uncertain = state.uncertain) {
    await this.save({
      ...state,
      openingIntent: undefined,
      pending: null,
      summary: { ...state.summary, blocked: false },
      uncertain,
    });
    return this.state!;
  }
  private async recover(state: State, unsent = false) {
    const { pending, openingIntent } = state;
    if (!pending || !openingIntent) return state;
    const retired = await this.opening
      ?.retire(openingIntent)
      .catch(() => false);
    const { policy, sessionId } = state.summary;
    if (retired || unsent)
      return this.release({
        ...state,
        summary: unchargedSummary(state.summary, pending, policy),
      });
    const ref = await this.opening
      ?.reference(openingIntent)
      .catch(() => undefined);
    if (!ref || !policy || !sessionId) return state;
    const row = { id: pending, openingIntent, sessionId, policy, ref };
    return this.release(state, [...state.uncertain, row]);
  }
  async review(observe: ObserveCharge) {
    const state = await this.serial(async () =>
      this.recoverIfIdle(await this.load()),
    );
    const unproven =
      state.pending !== null &&
      (!state.openingIntent || state.openingIntent !== this.liveIntent);
    const results = await Promise.all(
      state.uncertain.map((row) => this.reviewCharge(row, observe)),
    );
    if (unproven) throw new LegacyPaymentReview();
    return !state.pending && results.every(Boolean);
  }
  private reviewCharge(row: UncertainCharge, observe: ObserveCharge) {
    const current = this.checking.get(row.openingIntent);
    if (current) return current;
    const result = this.observeCharge(row, observe).finally(() =>
      this.checking.delete(row.openingIntent),
    );
    this.checking.set(row.openingIntent, result);
    return result;
  }
  private async observeCharge(row: UncertainCharge, observe: ObserveCharge) {
    if (await this.opening?.retired(row.openingIntent).catch(() => false)) {
      await this.settle(row);
      return true;
    }
    const charge = await observe(row.ref, row.policy).catch(() => undefined);
    if (!charge) return false;
    if (charge.transaction !== null || charge.sessionApproval)
      await this.settle(row, charge);
    else if (charge.chargeAtomic === '0') await this.settle(row);
    else return false;
    return true;
  }
  private settle(row: UncertainCharge, charge?: ObservedCharge) {
    return this.serial(async () => {
      const state = await this.load();
      if (this.failed || !state.uncertain.includes(row))
        throw new Error('Payment needs review');
      await this.save({
        ...state,
        summary: charge
          ? chargedSummary(state.summary, row, { ...charge, free: false })
          : unchargedSummary(state.summary, row.id, row.policy),
        uncertain: state.uncertain.filter((item) => item !== row),
      });
    });
  }
  private recoverIfIdle(state: State) {
    return state.openingIntent && state.openingIntent !== this.liveIntent
      ? this.recover(state)
      : state;
  }
  recoverOpening(unsent = false) {
    return this.serial(async () => {
      this.liveIntent = undefined;
      await this.recover(await this.load(), unsent);
    });
  }
  private serial<T>(work: () => Promise<T>) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  private async load() {
    if (this.state) return this.state;
    const text = await this.files.read();
    if (text === undefined)
      return (this.state = {
        version: DESKTOP_X402.VERSION,
        summary: emptyX402(),
        pending: null,
        uncertain: [],
      });
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object')
      throw new Error('Spending record unavailable');
    const saved = value as Record<string, unknown>;
    if (
      saved.version !== DESKTOP_X402.VERSION ||
      (saved.pending !== null && !x402Id(saved.pending))
    )
      throw new Error('Spending record unavailable');
    const summary = parseX402Summary(storedSummary(saved.summary));
    if (Boolean(saved.pending) !== summary.blocked)
      throw new Error('Spending record unavailable');
    if (
      saved.openingIntent !== undefined &&
      !isOpeningIntent(saved.openingIntent)
    )
      throw new Error('Invalid payment reservation');
    this.state = {
      ...(saved.openingIntent && { openingIntent: saved.openingIntent }),
      version: DESKTOP_X402.VERSION,
      summary,
      pending: saved.pending,
      uncertain: parseUncertainCharges(saved.uncertain, summary, saved.pending),
    };
    return this.state;
  }
  private async save(next: State) {
    try {
      await this.files.write(JSON.stringify(next));
      this.state = next;
    } catch {
      this.failed = true;
      throw new Error(
        'Spending record could not be saved. No further requests are allowed.',
      );
    }
  }
  async summary() {
    return this.serial(async () => {
      const state = await this.load();
      const { summary, uncertain } = await this.recoverIfIdle(state);
      return structuredClone({
        ...summary,
        ...uncertainSpending(uncertain),
        blocked: summary.blocked || this.failed,
      });
    });
  }
  authorize(input: BuyerApiPolicy, limitAtomic: string) {
    return this.serial(async () => {
      const state = await this.load();
      if (this.failed || state.pending || state.summary.active)
        throw new Error('Finish or review the existing chat budget first');
      const policy = spendingPolicy(input);
      if (
        !buyerAtomic(limitAtomic) ||
        BigInt(limitAtomic) < BigInt(policy.maxAtomic)
      )
        throw new Error('Budget must cover the maximum cost of one response');
      await this.save({
        ...state,
        summary: {
          ...state.summary,
          active: true,
          blocked: false,
          sessionId: randomUUID(),
          policy,
          limitAtomic,
          spentAtomic: '0',
        },
      });
      return structuredClone(this.state!.summary);
    });
  }
  reserve(id: string, confirmedPolicy?: BuyerApiPolicy, intent?: string) {
    return this.serial(async () => {
      const state = await this.load();
      // A confirmed seller authorizes this response only. Persist its reservation
      // with the same recovery rules as a request under an optional chat budget.
      const single = !state.summary.active && confirmedPolicy;
      const summary = single
        ? {
            ...state.summary,
            sessionId: randomUUID(),
            policy: spendingPolicy(single),
            limitAtomic: single.maxAtomic,
            spentAtomic: '0',
          }
        : state.summary;
      if (
        this.failed ||
        state.pending ||
        (!single && !summary.active) ||
        (confirmedPolicy &&
          confirmedPolicy.policyId !== summary.policy?.policyId) ||
        !summary.policy ||
        !x402Id(id) ||
        !answerRecordable(
          { ...summary, ...uncertainSpending(state.uncertain) },
          id,
        )
      )
        throw new Error('Chat budget is unavailable or needs review');
      if (
        committedAtomic({
          ...summary,
          ...uncertainSpending(state.uncertain),
        }) +
          BigInt(summary.policy.maxAtomic) >
        BigInt(summary.limitAtomic)
      )
        throw new Error(
          'Remaining budget cannot cover the maximum cost of another response',
        );
      if (intent) {
        await this.opening!.arm(intent);
        this.liveIntent = intent;
      }
      await this.save({
        ...state,
        openingIntent: intent,
        pending: id,
        summary: { ...summary, blocked: true },
      });
      return structuredClone(summary.policy);
    });
  }
  // A free-only turn cannot create a financial obligation. Record its completed answer independently of any paid budget.
  recordFree(id: string, policy: BuyerApiPolicy) {
    return this.serial(async () => {
      const state = await this.load();
      if (
        state.pending ||
        this.failed ||
        policy.maxAtomic !== '0' ||
        !answerRecordable(
          { ...state.summary, ...uncertainSpending(state.uncertain) },
          id,
        )
      )
        throw new Error('Chat history is unavailable or needs review.');
      const record = {
        id,
        policy,
        sessionId: randomUUID(),
        at: Date.now(),
        chargeAtomic: '0',
        transaction: null,
        free: true,
      };
      const summary = parseX402Summary({
        ...state.summary,
        records: [...state.summary.records, record],
      });
      await this.save({ ...state, summary });
      return structuredClone(summary);
    });
  }
  complete(
    id: string,
    result: ObservedCharge & { free: boolean },
    selectedModel?: string,
  ) {
    return this.serial(async () => {
      const state = await this.load();
      const { policy, sessionId } = state.summary;
      if (this.failed || state.pending !== id || !policy || !sessionId)
        throw new Error('Payment needs review');
      const next = chargedSummary(
        { ...state.summary, blocked: false },
        { id, sessionId, policy },
        result,
        selectedModel,
      );
      await this.save({
        ...state,
        summary: next,
        openingIntent: undefined,
        pending: null,
      });
      return structuredClone(next);
    });
  }
  // Only a trusted buyer response can prove non-transmission; never exposed as a renderer action.
  cancelUnsent(id: string) {
    return this.serial(async () => {
      const state = await this.load();
      if (this.failed || state.pending !== id)
        throw new Error('Payment needs review');
      await this.release(state);
    });
  }
  // Zero spending authority cannot leave a financial obligation; this records no successful response.
  releaseFree(id: string) {
    return this.serial(async () => {
      const state = await this.load();
      if (
        this.failed ||
        state.pending !== id ||
        state.summary.policy?.maxAtomic !== '0'
      )
        throw new Error('Payment needs review');
      await this.release(state);
    });
  }
  finish() {
    return this.serial(async () => {
      const state = await this.load();
      if (this.failed || state.pending)
        throw new Error(
          'An unfinished payment needs review before this budget can close',
        );
      await this.save({
        ...state,
        summary: { ...state.summary, active: false },
      });
      return structuredClone(this.state!.summary);
    });
  }
}
