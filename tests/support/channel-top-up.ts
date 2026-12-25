// Raises the escrow of an open channel on the local chain, as the payer's signed top-up does.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { blockhash } from '@solana/kit';
import { isBatchPayload, TOKEN_PROGRAM_ADDRESS } from '@x402/svm';
import { buildBatchTopUpPayload } from '@x402/svm/batch-settlement/client';

import type { Rig } from './unsent-opening';

export async function topUpChannel(rig: Rig, amount: string) {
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
    requirements: {
      scheme: 'batch-settlement',
      network: vm.network,
      asset: terms.mint,
      amount: '1',
      payTo: terms.payTo,
      maxTimeoutSeconds: 60,
      extra: { feePayer: terms.feePayer, tokenProgram: TOKEN_PROGRAM_ADDRESS },
    },
  });
  assert.equal(payload.type, 'deposit');
  assert.ok('deposit' in payload);
  await vm.signer.sendTransaction(
    await vm.signer.signTransaction(
      payload.deposit.transaction,
      vm.feePayer.address,
      vm.network,
    ),
    vm.network,
  );
}
