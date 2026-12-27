import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { blockhash } from '@solana/kit';
import { isBatchPayload } from '@x402/svm';
import { buildBatchTopUpPayload } from '@x402/svm/batch-settlement/client';
import { BatchSvmScheme } from '@x402/svm/batch-settlement/facilitator';

import { requirementsFor } from '../../packages/payments-upto/src/batch-session-checks';
import type { Rig } from './unsent-opening';

type Recharged = Pick<Rig, 'vm' | 'terms'> & {
  sellerOptions: Pick<Rig['sellerOptions'], 'paths'>;
};

export async function topUpTransaction(rig: Recharged, amount: string) {
  const { vm, terms } = rig;
  const { opening } = JSON.parse(
    await readFile(rig.sellerOptions.paths.state, 'utf8'),
  );
  assert.ok(isBatchPayload(opening));
  const hints = vm.hints();
  const payload = await buildBatchTopUpPayload({
    signer: vm.payer,
    channel: {
      channelConfig: opening.channelConfig,
      chargedCumulativeAmount: '0',
      deposit: terms.depositAtomic,
    },
    depositAmount: amount,
    blockhash: {
      blockhash: blockhash(hints.recentBlockhash),
      lastValidBlockHeight: BigInt(hints.lastValidBlockHeight),
    },
    requirements: { ...(await requirementsFor(terms)), amount: '1' },
  });
  assert.equal(payload.type, 'deposit');
  assert.ok('deposit' in payload);
  return payload.deposit.transaction;
}

export async function submitTopUp(
  { vm }: Pick<Rig, 'vm'>,
  transaction: string,
) {
  const sent = await vm.signer.sendTransaction(
    await vm.signer.signTransaction(
      transaction,
      vm.feePayer.address,
      vm.network,
    ),
    vm.network,
  );
  assert.ok(vm.signatureSucceeded(sent), 'the top-up failed');
}

export async function topUpChannel(rig: Rig, amount: string) {
  await submitTopUp(rig, await topUpTransaction(rig, amount));
}

export async function payOutWhileOpen(rig: Rig) {
  const { opening, voucher } = JSON.parse(
    await readFile(rig.sellerOptions.paths.state, 'utf8'),
  );
  assert.ok(isBatchPayload(opening));
  const requirements = await requirementsFor(rig.terms);
  const scheme = new BatchSvmScheme(rig.vm.signer);
  const { channelConfig } = opening;
  const { channelId } = voucher;
  for (const payload of [
    { type: 'claim', claims: [{ channelId, channelConfig, voucher }] },
    { type: 'settle', channels: [{ channelId, channelConfig }] },
  ]) {
    const paid = await scheme.settle(
      { x402Version: 2, accepted: requirements, payload },
      requirements,
    );
    assert.ok(paid.success, paid.errorReason);
  }
}
