import {
  address,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import { FINALIZED_COMMITMENT } from '@gyblos/config/network';

import type { nativeVm } from './paid-native-vm';

type Vm = Awaited<ReturnType<typeof nativeVm>>;
type Account = Awaited<ReturnType<Vm['accountInfo']>>;
interface Landed {
  signature: string;
  slot: bigint;
  finalAt: number;
  before: ReadonlyMap<string, Account>;
}

export function cliE2eFinality(vm: Vm) {
  let finalMs = 0;
  let landed: Landed[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const waiting = () =>
    (landed = landed.filter((entry) => entry.finalAt > Date.now()));
  const finalized = (commitment: unknown) =>
    commitment === undefined || commitment === FINALIZED_COMMITMENT;
  async function landing(wire: string, run: () => Promise<string>) {
    if (finalMs === 0) return run();
    const transaction = getTransactionDecoder().decode(
      Buffer.from(wire, 'base64'),
    );
    const keys = getCompiledTransactionMessageDecoder().decode(
      transaction.messageBytes,
    ).staticAccounts;
    const before = new Map<string, Account>();
    for (const key of keys)
      before.set(String(key), await vm.accountInfo(key, vm.network));
    vm.nextSlot();
    try {
      return await run();
    } finally {
      landed.push({
        signature: String(getSignatureFromTransaction(transaction)),
        slot: vm.slot(),
        finalAt: Date.now() + finalMs,
        before,
      });
    }
  }
  return {
    after: (ms: number) => (finalMs = ms),
    land(wire: string, run: () => Promise<string>) {
      const turn = queue.then(() => landing(wire, run));
      queue = turn.catch(() => undefined);
      return turn;
    },
    visible: (signature: string, commitment: unknown) =>
      !finalized(commitment) ||
      waiting().every((entry) => entry.signature !== signature),
    final: (signature: string) =>
      waiting().every((entry) => entry.signature !== signature),
    slot(commitment: unknown) {
      const [oldest] = finalized(commitment) ? waiting() : [];
      return oldest ? oldest.slot - 1n : vm.slot();
    },
    async account(id: string, commitment: unknown): Promise<Account> {
      const old = finalized(commitment)
        ? waiting().find((entry) => entry.before.has(id))
        : undefined;
      return old
        ? (old.before.get(id) ?? null)
        : vm.accountInfo(address(id), vm.network);
    },
  };
}
