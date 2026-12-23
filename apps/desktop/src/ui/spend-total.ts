import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { RESPONSE_COST_UNIT } from '../constants';
import { usdcDigits } from '../funding/model';
import { NETWORK_LABELS } from '../network-model';
import { recordNetwork, usdcMint } from '../network/model';
import type { ResponseCost } from '../response-metrics';
import type { X402Record } from '../x402-model';
import type { ChatMessage } from './chat-state';

export type SpendCharge = {
  chargeAtomic: string;
  policy: Pick<X402Record['policy'], 'mint' | 'network'>;
};

const USDC_DECIMALS = 6;
const usdcAtomic = (amount: string) => {
  const [whole = '', fraction = ''] = amount.split('.');
  return whole + fraction.padEnd(USDC_DECIMALS, '0');
};
const add = (values: readonly string[]) =>
  String(values.reduce((sum, value) => sum + BigInt(value), 0n));

export function spendTotal(charges: readonly SpendCharge[]) {
  const totals = [SOLANA_NETWORKS.MAINNET, SOLANA_NETWORKS.DEVNET].flatMap(
    (network) => {
      const rows = charges.filter(
        ({ policy }) => recordNetwork(policy.network) === network,
      );
      return [...new Set(rows.map(({ policy }) => policy.mint))].map((mint) => {
        const atomic = add(
          rows
            .filter(({ policy }) => policy.mint === mint)
            .map(({ chargeAtomic }) => chargeAtomic),
        );
        const amount = usdcMint(mint)
          ? usdcDigits(atomic) + ' ' + RESPONSE_COST_UNIT.USDC
          : atomic + ' ' + RESPONSE_COST_UNIT.ATOMIC;
        return { network, amount };
      });
    },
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

function elsewhere(costs: readonly ResponseCost[]) {
  return Object.values(RESPONSE_COST_UNIT).flatMap((unit) => {
    const amounts = costs
      .filter((cost) => cost.unit === unit)
      .map(({ amount }) => amount);
    if (!amounts.length) return [];
    const total =
      unit === RESPONSE_COST_UNIT.ATOMIC
        ? add(amounts)
        : usdcDigits(add(amounts.map(usdcAtomic)));
    return [`${total} ${unit} elsewhere`];
  });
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
  const others = paid.flatMap(({ id, metrics }) =>
    byAnswer.has(id) ? [] : (metrics?.cost ?? []),
  );
  if (!known.length && !others.length) return 'Cost unavailable';
  const total = [
    ...(known.length ? [spendTotal(known)] : []),
    ...elsewhere(others),
  ].join(', ');
  return known.length + others.length === paid.length
    ? total
    : 'At least ' + total;
}
