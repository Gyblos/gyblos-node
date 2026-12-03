import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  DEVNET,
  MAINNET,
  MAINNET_USDC,
  SOLANA_NETWORKS,
  type SolanaNetwork,
} from '@gyblos/config/network';
import {
  addFundsTitle,
  autoFundingNotice,
  fundingAmount,
  type BuyerFunding,
} from '@gyblos/desktop/funding-model';
import { usdcMint } from '@gyblos/desktop/network-channels';
import { createDesktopNetworkStore } from '@gyblos/desktop/network-selection';
import {
  chatPaymentLabel,
  networkFocusIndex,
  networkStatus,
  solanaClusterLabel,
} from '@gyblos/desktop/network-view';
import {
  RECOVERY_STATE,
  type RecoveryChannel,
} from '@gyblos/desktop/recovery-model';
import { createRecoveryStore } from '@gyblos/desktop/recovery-store';
import {
  RECOVERY_ERRORS,
  recoveryPolling,
  recoveryRowLine,
  recoverySolNeeded,
} from '@gyblos/desktop/recovery-view';

const UI = 'apps/desktop/src/ui/';
const channelId = '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';
const other = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const gone: RecoveryChannel = {
  channelId,
  seller: '4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap',
  depositAtomic: '1000000',
  spentAtomic: '380000',
  returnAtomic: '620000',
  state: RECOVERY_STATE.GONE,
  graceSeconds: 900,
  feeLamports: '10000',
  solLamports: '20000000',
  resumesAfterRestart: false,
};
const waiting: RecoveryChannel = {
  ...gone,
  state: RECOVERY_STATE.WAITING,
  readyAt: 1_700_000_900_000,
  feeLamports: '5000',
  resumesAfterRestart: true,
};
const mainnetFunding: BuyerFunding = {
  network: MAINNET,
  payer: '11111111111111111111111111111111',
  balanceAtomic: '400000',
  faucetAvailable: false,
  channelRemainingAtomic: null,
};
const ui = (file: string) => readFile(UI + file, 'utf8');
function recoveryBridge(
  rows: RecoveryChannel[][],
  started: RecoveryChannel | null,
) {
  let lists = 0;
  const bridge: Window['desktopRecovery'] = {
    list: async () => rows[Math.min(lists++, rows.length - 1)] ?? null,
    start: async () => started,
  };
  return { bridge, lists: () => lists };
}
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function networkBridge(current: () => Promise<{ network: SolanaNetwork }>) {
  const pending = deferred<boolean>();
  const selected: SolanaNetwork[] = [];
  return {
    bridge: {
      current,
      select: async (network: SolanaNetwork) => {
        selected.push(network);
        return pending.promise;
      },
    },
    finish: pending.resolve,
    selected,
  };
}

void test('F1: Mainnet labels never say devnet or test funds', async () => {
  assert.equal(networkStatus(SOLANA_NETWORKS.MAINNET), 'Mainnet');
  assert.equal(
    networkStatus(SOLANA_NETWORKS.DEVNET),
    'Testnet · test funds only',
  );
  assert.equal(
    chatPaymentLabel({ network: MAINNET, maxAtomic: '10000' }),
    'x402 · Mainnet',
  );
  assert.equal(
    chatPaymentLabel({ network: DEVNET, maxAtomic: '10000' }),
    'x402 · Testnet',
  );
  assert.equal(solanaClusterLabel(MAINNET), 'Solana mainnet');
  assert.equal(solanaClusterLabel(DEVNET), 'Solana devnet');
  assert.doesNotMatch(autoFundingNotice(false), /devnet|testnet/i);
  const sources = {
    'SystemStatus.tsx': "'Testnet · test funds only'",
    'ComposerFunding.tsx': 'data-network="testnet"',
    'Chat.tsx': "'x402 · devnet'",
    'X402Payments.tsx': '<Badge>Solana devnet</Badge>',
    'Settings.tsx': 'USDC payments use Solana devnet.',
  };
  for (const [file, fixed] of Object.entries(sources))
    assert.ok(!(await ui(file)).includes(fixed), file + ' hard-codes devnet');
});

void test('F2: UI checks accept the mainnet USDC mint', async () => {
  assert.equal(usdcMint(MAINNET_USDC), true);
  for (const file of await readdir(UI)) {
    if (!file.endsWith('.tsx') && !file.endsWith('.ts')) continue;
    assert.doesNotMatch(await ui(file), /=== DEVNET_USDC/, file);
  }
});

void test('F3: a start the host refuses shows that recovery did not start', async () => {
  const refused = recoveryBridge([[gone]], gone);
  const store = createRecoveryStore(refused.bridge);
  await store.refresh();
  await store.start(channelId, mainnetFunding.payer);
  assert.equal(store.snapshot().errors[channelId], RECOVERY_ERRORS.NOT_STARTED);
  const halted = { ...waiting, resumesAfterRestart: false };
  const stopped = createRecoveryStore(recoveryBridge([[gone]], halted).bridge);
  await stopped.refresh();
  await stopped.start(channelId, mainnetFunding.payer);
  assert.equal(
    stopped.snapshot().errors[channelId],
    RECOVERY_ERRORS.NOT_STARTED,
  );
  const started = createRecoveryStore(recoveryBridge([[gone]], waiting).bridge);
  await started.refresh();
  await started.start(channelId, mainnetFunding.payer);
  assert.equal(started.snapshot().errors[channelId], undefined);
  assert.equal(started.snapshot().channels[0]?.state, RECOVERY_STATE.WAITING);
  const failed = createRecoveryStore(recoveryBridge([[gone]], null).bridge);
  await failed.refresh();
  await failed.start(channelId, mainnetFunding.payer);
  assert.equal(
    failed.snapshot().errors[channelId],
    RECOVERY_ERRORS.START_FAILED,
  );
});

void test('F4: recovery keeps polling while a row is short of SOL and re-enables once SOL arrives', async () => {
  const short = { ...gone, solLamports: '0' };
  const host = recoveryBridge([[short], [gone]], null);
  const store = createRecoveryStore(host.bridge);
  await store.refresh();
  assert.equal(
    recoverySolNeeded(store.snapshot().channels[0] ?? gone),
    '10000',
  );
  assert.equal(recoveryPolling(store.snapshot().channels), true);
  await store.refresh();
  assert.equal(host.lists(), 2);
  assert.equal(recoverySolNeeded(store.snapshot().channels[0] ?? short), '0');
  assert.equal(recoveryPolling(store.snapshot().channels), false);
  assert.equal(recoveryPolling([{ ...gone, solLamports: null }]), true);
  assert.equal(recoveryPolling([waiting]), true);
  assert.equal(
    recoveryPolling([
      { ...gone, state: RECOVERY_STATE.DONE, solLamports: '0' },
    ]),
    false,
  );
});

void test('F7: a recovery error belongs to its channel and clears when its dialog closes', async () => {
  const store = createRecoveryStore(
    recoveryBridge([[gone, { ...gone, channelId: other }]], null).bridge,
  );
  await store.refresh();
  await store.start(channelId, mainnetFunding.payer);
  assert.equal(
    store.snapshot().errors[channelId],
    RECOVERY_ERRORS.START_FAILED,
  );
  assert.equal(store.snapshot().errors[other], undefined);
  store.clearError(channelId);
  assert.equal(store.snapshot().errors[channelId], undefined);
});

void test('F5: Add funds follows the host funding network while the network bridge is unresolved', async () => {
  const store = createDesktopNetworkStore(
    networkBridge(() => Promise.reject(new Error('synthetic'))).bridge,
    () => undefined,
  );
  await store.load();
  assert.equal(store.snapshot().network, null);
  assert.equal(addFundsTitle(mainnetFunding), 'Add funds · Mainnet');
  assert.equal(
    addFundsTitle({ ...mainnetFunding, network: DEVNET }),
    'Add funds · Testnet',
  );
  assert.equal(addFundsTitle(null), 'Add funds');
  assert.doesNotMatch(await ui('BuyerFunding.tsx'), /useDesktopNetwork/);
});

void test('F8: the network switch is pending until select finishes, and arrows only move focus', async () => {
  const host = networkBridge(async () => ({
    network: SOLANA_NETWORKS.DEVNET,
  }));
  let reloads = 0;
  const store = createDesktopNetworkStore(host.bridge, () => reloads++);
  assert.equal(store.snapshot().network, null);
  await store.load();
  assert.equal(store.snapshot().network, SOLANA_NETWORKS.DEVNET);
  const first = store.select(SOLANA_NETWORKS.MAINNET);
  assert.equal(store.snapshot().pending, true);
  assert.equal(await store.select(SOLANA_NETWORKS.MAINNET), false);
  host.finish(false);
  assert.equal(await first, false);
  assert.equal(store.snapshot().pending, false);
  assert.deepEqual(host.selected, [SOLANA_NETWORKS.MAINNET]);
  assert.equal(reloads, 0);
  assert.equal(networkFocusIndex('ArrowRight', 0, 2), 1);
  assert.equal(networkFocusIndex('ArrowLeft', 0, 2), 1);
  assert.equal(networkFocusIndex('Enter', 0, 2), undefined);
  assert.equal(networkFocusIndex(' ', 0, 2), undefined);
  assert.equal(networkFocusIndex('ArrowLeft', 0, 2, true), undefined);
  assert.equal(networkFocusIndex('ArrowRight', 0, 2, true), undefined);
  const titlebar = await ui('WindowTitlebar.tsx');
  const keys = titlebar.slice(
    titlebar.indexOf('onKeyDown'),
    titlebar.indexOf('DESKTOP_NETWORKS.map'),
  );
  assert.doesNotMatch(keys, /choose\(|select\(/);
  assert.match(titlebar, /disabled=\{pending \|\|/);
});

void test('structure: network state lives in a store, not in module state', async () => {
  const first = createDesktopNetworkStore(undefined, () => undefined);
  const second = createDesktopNetworkStore(
    networkBridge(async () => ({ network: SOLANA_NETWORKS.MAINNET })).bridge,
    () => undefined,
  );
  await second.load();
  assert.equal(first.snapshot().network, null);
  assert.equal(second.snapshot().network, SOLANA_NETWORKS.MAINNET);
  const state = await ui('DesktopNetworkState.tsx');
  assert.doesNotMatch(state, /^(let|const listeners)/m);
});

void test('structure: recovery amounts use the shared USDC formatter', () => {
  assert.equal(
    recoveryRowLine(gone, 0),
    fundingAmount(gone.returnAtomic) +
      ' of your deposit is still in its channel.',
  );
});
