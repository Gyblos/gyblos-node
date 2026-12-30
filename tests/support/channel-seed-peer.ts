import assert from 'node:assert/strict';

import {
  buyerKeyCeiling,
  permitsBuyerKeyReservation,
} from '@gyblos/core/buyer-key-budget';
import { idleReleaseAllowed } from '@gyblos/core/channel-reconcile';
import {
  GenerationSlots,
  type RequestPlace,
} from '@gyblos/core/generation-slots';
import { entryDeposit } from '@gyblos/payments-upto/batch-session';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import {
  SESSION_STATES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import {
  createSessionBlockVerifier,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import {
  parseSessionTopUpReply,
  parseSessionTopUpRequest,
  SESSION_TOP_UP,
} from '@gyblos/protocol/session-top-up';

import { block } from './session-blocks';

function checkpoint(entry: SessionRequest, price: number, spent: string) {
  const chargedAtomic = String(3 * price);
  return {
    ...block,
    requestId: entry.requestId,
    requestDigest: entry.requestDigest,
    bill: {
      ...entry,
      chargedAtomic,
      cumulativeAtomic: String(BigInt(spent) + BigInt(chargedAtomic)),
    },
    terminal: {
      text: block.text,
      usage: block.usage,
      finishReason: ENGINE_DONE_REASONS.STOP,
    },
    salt: 'ab'.repeat(32),
  };
}

async function verify(
  entry: SessionRequest,
  frame: SessionCheckpoint,
  price: number,
  deposit: string,
  spent: string,
) {
  const meter = (outputTokens: number) => ({
    inputTokens: 2,
    outputTokens,
    chargedAtomic: String((2 + outputTokens) * price),
  });
  const verifier = createSessionBlockVerifier({
    binding: frame,
    request: entry,
    baseAtomic: '0',
    channelTotal: () => spent,
    depositAtomic: deposit,
    maxTokens: 8,
    blockTargetTokens: 4,
    claim: async (usage) => meter(usage.outputTokens),
    verify: async (text) => meter(text.length),
  });
  const sealed = await sealSessionCheckpoint(frame);
  const { digest } = await verifier.acceptSealed(sealed);
  return { frame, price, digest, verifier };
}

export class SeedPeer {
  private slots: GenerationSlots;
  private readonly live = new Map<
    string,
    { entry: SessionRequest; place: RequestPlace }
  >();
  private pending?: Awaited<ReturnType<typeof verify>>;
  private spent = '0';
  private held = 0n;
  private deposit: string;
  private closed = false;
  constructor(
    private readonly width: number,
    private readonly initial: string,
  ) {
    this.slots = new GenerationSlots(width);
    this.deposit = initial;
  }

  summary() {
    const available = buyerKeyCeiling(
      this.deposit,
      this.spent,
      String(this.held),
      this.deposit,
    );
    assert.ok(available);
    return {
      available: BigInt(available),
      active: this.live.size,
      pending: !!this.pending,
      paid: BigInt(this.spent),
    };
  }

  get heldAtomic() {
    return this.held;
  }

  get approvedAtomic() {
    return BigInt(this.pending?.frame.bill.cumulativeAtomic ?? this.spent);
  }

  get full() {
    return this.slots.full;
  }

  admit(entry: SessionRequest) {
    if (
      this.pending ||
      this.closed ||
      !permitsBuyerKeyReservation(
        this.deposit,
        this.spent,
        String(this.held),
        entry.maxAtomic,
      )
    )
      return false;
    const place = this.slots.take();
    if (!place) return false;
    this.live.set(entry.requestId, { entry, place });
    this.held += BigInt(entry.maxAtomic);
    return true;
  }

  release(id: string) {
    const row = this.live.get(id);
    assert.ok(row);
    assert.notEqual(id, this.pending?.frame.requestId);
    this.held -= BigInt(row.entry.maxAtomic);
    this.live.delete(id);
    row.place.free();
  }

  async send(id: string, price: number) {
    const row = this.live.get(id);
    assert.ok(row && !this.pending);
    const frame = checkpoint(row.entry, price, this.spent);
    this.pending = await verify(
      row.entry,
      frame,
      price,
      this.deposit,
      this.spent,
    );
    return this.pending.digest;
  }

  async acknowledge(digest: string, total: bigint) {
    assert.ok(this.pending);
    const { frame, verifier } = this.pending;
    const { version, channelId, requestId, requestDigest, index } = frame;
    verifier.acknowledge({
      kind: SESSION_BLOCK_KINDS.ACK,
      version,
      channelId,
      requestId,
      requestDigest,
      index,
      blockDigest: digest,
      cumulativeAtomic: String(total),
    });
    await verifier.reveal(frame);
    verifier.finish();
    this.spent = frame.bill.cumulativeAtomic;
    this.pending = undefined;
    this.release(requestId);
  }

  async restart() {
    const { pending, entries, deposit, spent } = structuredClone({
      pending: this.pending && {
        frame: this.pending.frame,
        price: this.pending.price,
        digest: this.pending.digest,
      },
      entries: [...this.live.values()].map((row) => row.entry),
      deposit: this.deposit,
      spent: this.spent,
    });
    const restored = new SeedPeer(this.width, this.initial);
    restored.deposit = deposit;
    restored.spent = spent;
    for (const entry of entries) assert.ok(restored.admit(entry));
    if (pending) {
      const row = restored.live.get(pending.frame.requestId);
      assert.ok(row);
      restored.pending = await verify(
        row.entry,
        pending.frame,
        pending.price,
        deposit,
        spent,
      );
      assert.equal(restored.pending.digest, pending.digest);
    }
    return restored;
  }

  recharge(amount: number) {
    const request = parseSessionTopUpRequest({
      version: SESSION_TOP_UP.version,
      channelId: block.channelId,
      depositAtomic: this.deposit,
      amountAtomic: String(amount),
      transaction: 'AQ==',
    });
    const depositAtomic = parseSessionTopUpReply({
      version: request.version,
      depositAtomic: String(
        BigInt(request.depositAtomic) + BigInt(request.amountAtomic),
      ),
    });
    this.deposit = entryDeposit({
      terms: { depositAtomic: this.initial },
      stored: { recharged: { depositAtomic, committedAtomic: depositAtomic } },
    });
  }

  close() {
    if (
      !idleReleaseAllowed(
        {
          terms: {
            expiresAt: 10,
            depositAtomic: this.initial,
            sellerNodeId: '34'.repeat(32),
          },
          requestId: this.pending?.frame.requestId ?? null,
          uncertain: false,
          ready: true,
          refundedAtomic: '0',
          stored: {
            snapshot: {
              expiresAt: 10,
              channelId: block.channelId,
              state: this.closed ? SESSION_STATES.CLOSED : SESSION_STATES.OPEN,
              cumulativeAtomic: this.spent,
              reservedAtomic: String(this.held),
            },
            lastActivity: 0,
            pending: !!this.pending,
            recoverable: false,
          },
        },
        1,
      )
    )
      return undefined;
    this.closed = true;
    return BigInt(this.deposit) - BigInt(this.spent);
  }
}
