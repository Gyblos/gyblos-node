import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { RESPONSE_COST_UNIT } from '../constants';
import { usdcDigits } from '../funding/model';
import { NETWORK_LABELS } from '../network-model';
import { recordNetwork, usdcMint } from '../network/model';
import type { X402Record } from '../x402-model';
import type { ChatMessage } from './chat-state';

export type SpendCharge = {
  chargeAtomic: string;
  policy: Pick<X402Record['policy'], 'mint' | 'network'>;
};

const add = (values: readonly string[]) =>
  String(values.reduce((sum, value) => sum + BigInt(value), 0n));

function amounts(charges: readonly SpendCharge[]) {
  return [...new Set(charges.map(({ policy }) => policy.mint))].map((mint) => {
    const atomic = add(
      charges
        .filter(({ policy }) => policy.mint === mint)
        .map(({ chargeAtomic }) => chargeAtomic),
    );
    return usdcMint(mint)
      ? usdcDigits(atomic) + ' ' + RESPONSE_COST_UNIT.USDC
      : atomic + ' ' + RESPONSE_COST_UNIT.ATOMIC;
  });
}

export function spendTotal(charges: readonly SpendCharge[]) {
  const totals = [SOLANA_NETWORKS.MAINNET, SOLANA_NETWORKS.DEVNET].flatMap(
    (network) =>
      amounts(
        charges.filter(
          ({ policy }) => recordNetwork(policy.network) === network,
        ),
      ).map((amount) => ({ network, amount })),
  );
  const real = totals.every(
    ({ network }) => network === SOLANA_NETWORKS.MAINNET,
  );
  return totals
    .map(({ network, amount }) =>
      real ? amount : NETWORK_LABELS[network] + ' ' + amount,
    )
    .join(', ');
}

export function conversationSpend(
  answers: readonly Pick<ChatMessage, 'id' | 'model' | 'metrics'>[],
  records: readonly X402Record[] | undefined,
) {
  const paid = answers.filter(({ model }) => !model.free);
  if (!paid.length) return 'Free';
  if (!records) return 'Cost unavailable';
  const byAnswer = new Map(
    records.map((record) => [record.id + '-assistant', record]),
  );
  const known = paid.flatMap(({ id }) => byAnswer.get(id) ?? []);
  if (!known.length) return 'Cost unavailable';
  const complete = paid.every(({ id, metrics }) =>
    Boolean(byAnswer.has(id) || metrics?.cost),
  );
  const total = amounts(known).join(', ');
  return complete ? total : 'At least ' + total;
}
