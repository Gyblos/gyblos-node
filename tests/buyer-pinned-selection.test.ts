import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import {
  pinnedConfirmation,
  pinnedSelection,
  type PinnedConfirmation,
} from '@gyblos/buyer/pinned-selection';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import type { RetirementState } from '@gyblos/buyer/session-retirement';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_BADGES, SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  UnsentSellerBusyError,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { renewBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  DATA_RETENTION,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { retire } from './support/session-retirement';

const POLICY: BuyerRouteSelection = {
  priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
};

function noOffer() {
  return new FreeSelectionFailure({
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
  });
}

function probes(blocker: typeof SESSION_CODES.CLOSED | null) {
  const calls: string[] = [];
  const confirm: PinnedConfirmation = async () => {
    calls.push('confirm');
    return { blocker, channelRemainingAtomic: null };
  };
  return {
    calls,
    confirm,
    refuse:
      () =>
      (error: unknown): never => {
        calls.push('refuse');
        throw error;
      },
  };
}

function selectFailing(failure: unknown) {
  return async () => Promise.reject(failure);
}

void test('a pinned seller whose channel closed is refused as closed after selection finds no offer', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(noOffer()),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.CLOSED &&
      error.nodeId === 'node-a',
  );
  assert.deepEqual(probe.calls, ['confirm', 'refuse']);
});

void test('a pinned seller whose channel is still usable keeps the selection failure', async () => {
  const probe = probes(null);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['confirm', 'refuse']);
});

void test('a free request never reads the pinned channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '0',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['refuse']);
});

void test('an unpinned request never reads a pinned channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      undefined,
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['refuse']);
});

void test('a selection that succeeds returns the winner without reading the channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const winner = await pinnedSelection(
    probe.confirm,
    'node-a',
    '1000',
    async () => 'winner',
    probe.refuse,
  )(new Set(), new AbortController().signal, POLICY);
  assert.equal(winner, 'winner');
  assert.deepEqual(probe.calls, []);
});

void test('a busy seller that routing will retry is not reported unserved yet', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const busy = new UnsentSellerBusyError('node-a');
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(busy),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === busy,
  );
  assert.deepEqual(probe.calls, []);
});

function pinnedConfig(
  rig: Awaited<ReturnType<typeof sessionRig>>,
): BuyerSelectionConfig {
  return {
    session: {
      depositAtomic: '1000',
      lifetimeMs: 3_600_000,
      withdrawDelaySeconds: 900,
    },
    request: {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      reasoning: REASONING_LEVELS.OFF,
      lowestReasoning: null,
      network: rig.terms.network,
      asset: rig.terms.mint,
      maxTokens: 8,
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      maxAtomic: '10',
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [DATA_RETENTION.NONE],
    },
    sellers: [
      {
        owner: rig.terms.owner,
        nodeId: rig.terms.sellerNodeId,
        relayUrl: null,
        directAddresses: [],
      },
    ],
    pinnedNodeId: rig.terms.sellerNodeId,
  };
}

function journalConfirmation(
  config: BuyerSelectionConfig,
  role: RoleConfig,
  state: RetirementState,
  clock: () => number,
): PinnedConfirmation {
  return pinnedConfirmation(
    { prepared: { config }, role },
    { channelClock: clock },
    state,
  );
}

function buyerRole(rig: Awaited<ReturnType<typeof sessionRig>>): RoleConfig {
  return {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    role: P2P_ROLES.BUYER,
    rpcUrl: 'http://127.0.0.1:9',
    mint: rig.terms.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    buyer: rig.terms.buyer,
    nodeId: 'cd'.repeat(32),
  };
}

async function pinnedFailure(
  confirm: PinnedConfirmation,
  pin: string | undefined,
  failure: unknown,
) {
  return pinnedSelection(
    confirm,
    pin,
    '1000',
    selectFailing(failure),
    () =>
      (error: unknown): never => {
        throw error;
      },
  )(new Set(), new AbortController().signal, POLICY).then(
    () => assert.fail('a failed pinned selection must reject'),
    (error: unknown) => error,
  );
}

async function withHome<T>(root: string, run: () => Promise<T>) {
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = root;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  }
}

void test('a pinned seller whose channel is retired only in the runtime memory is refused as closed', async () => {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    const config = pinnedConfig(rig);
    const state: RetirementState = {};
    await retire(
      state,
      rig.terms.sellerNodeId,
      rig.buyer.snapshot().channelId!,
    );
    const failure = await withHome(rig.root, () =>
      pinnedFailure(
        journalConfirmation(config, buyerRole(rig), state, rig.now),
        rig.terms.sellerNodeId,
        noOffer(),
      ),
    );
    assert.ok(
      failure instanceof UnsentSellerChoiceError,
      `expected a closed-channel refusal, received ${String(failure)}`,
    );
    assert.equal(failure.code, SESSION_CODES.CLOSED);
    assert.equal(failure.nodeId, rig.terms.sellerNodeId);
  } finally {
    await rig.dispose();
  }
});

void test('a pin the journal records as retired is refused as closed instead of its rejection code', async () => {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    const channelId = rig.buyer.snapshot().channelId!;
    await rig.dispose();
    await renewBatchSession({
      paths: rig.buyerOptions.paths,
      expectedChannelId: channelId,
      terms: {
        ...rig.terms,
        sellerNodeId: 'ab'.repeat(32),
        owner: rig.terms.authorizer,
        payTo: rig.terms.authorizer,
        depositAtomic: '960',
        expiresAt: rig.terms.expiresAt + 1,
      },
      now: rig.now,
      observe: async () => assert.fail('a retired channel is not observed'),
      totalBudgetAtomic: '1000',
      retire: true,
      switchSeller: true,
    });
    const config = pinnedConfig(rig);
    for (const code of [
      SELLER_SELECTION_CODES.PINNED_REJECTED,
      SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN,
    ] as const) {
      const decision =
        code === SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN
          ? { ok: false as const, code, cooldownUntil: rig.now() + 5000 }
          : { ok: false as const, code };
      const failure = await withHome(rig.root, () =>
        pinnedFailure(
          journalConfirmation(config, buyerRole(rig), {}, rig.now),
          rig.terms.sellerNodeId,
          new FreeSelectionFailure(decision),
        ),
      );
      assert.ok(
        failure instanceof UnsentSellerChoiceError,
        `expected a closed-channel refusal for ${code}, received ${String(failure)}`,
      );
      assert.equal(failure.code, SESSION_CODES.CLOSED);
      assert.equal(failure.nodeId, rig.terms.sellerNodeId);
    }
  } finally {
    await rig.dispose();
  }
});

void test('an expired pinned channel keeps its expiry verdict even when the runtime recorded its retirement', async () => {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    const config = pinnedConfig(rig);
    const state: RetirementState = {};
    await retire(
      state,
      rig.terms.sellerNodeId,
      rig.buyer.snapshot().channelId!,
    );
    rig.time(rig.terms.expiresAt);
    const failure = noOffer();
    const outcome = await withHome(rig.root, () =>
      pinnedFailure(
        journalConfirmation(config, buyerRole(rig), state, rig.now),
        rig.terms.sellerNodeId,
        failure,
      ),
    );
    assert.equal(outcome, failure);
  } finally {
    await rig.dispose();
  }
});

void test('a soft pool pin never reads the channel retirement or the journal', async () => {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    const config = pinnedConfig(rig);
    const soft = {
      ...config,
      session: { ...config.session!, totalDepositAtomic: '2000' },
      routing: parseBuyerRoutingPolicy({ allowPinnedFallback: true }),
    };
    const state: RetirementState = {};
    await retire(
      state,
      rig.terms.sellerNodeId,
      rig.buyer.snapshot().channelId!,
    );
    const failure = noOffer();
    const outcome = await withHome(rig.root, () =>
      pinnedFailure(
        journalConfirmation(soft, buyerRole(rig), state, rig.now),
        rig.terms.sellerNodeId,
        failure,
      ),
    );
    assert.equal(outcome, failure);
  } finally {
    await rig.dispose();
  }
});

void test('a channel retired in memory for a previous seller is never reported as the new pin closure', async () => {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    const base = pinnedConfig(rig);
    const other = 'ab'.repeat(32);
    const config: BuyerSelectionConfig = {
      ...base,
      pinnedNodeId: other,
      sellers: [
        ...base.sellers,
        {
          owner: rig.terms.authorizer,
          nodeId: other,
          relayUrl: null,
          directAddresses: [],
        },
      ],
    };
    const state: RetirementState = {};
    await retire(
      state,
      rig.terms.sellerNodeId,
      rig.buyer.snapshot().channelId!,
    );
    const failure = noOffer();
    const outcome = await withHome(rig.root, () =>
      pinnedFailure(
        journalConfirmation(config, buyerRole(rig), state, rig.now),
        other,
        failure,
      ),
    );
    assert.equal(outcome, failure);
  } finally {
    await rig.dispose();
  }
});
