import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import type { GuardedWinner } from './confirmed-listing';
import type { PreparedSelection } from './free-selection';

export interface PromoNotice {
  accepted: boolean;
  nodeId: string;
  modelId: string;
  listed: TokenPricesV2;
  live: TokenPricesV2;
}

function promoAnswers() {
  const answers = new Map<string, boolean>();
  return {
    onPromo: (nodeId: string, accepted: boolean) => {
      answers.set(nodeId, accepted);
    },
    mark: <Winner extends { nodeId: string }>(winner: Winner) => {
      const promoAccepted = answers.get(winner.nodeId);
      return promoAccepted === undefined
        ? winner
        : { ...winner, promoAccepted };
    },
  };
}

export function promoControl<Options>(
  options: Options,
  { buyerAccessToken }: Pick<PreparedSelection, 'buyerAccessToken'>,
) {
  const { mark, onPromo } = promoAnswers();
  return { mark, control: { ...options, buyerAccessToken, onPromo } };
}

export function promoNotice(winner: GuardedWinner): PromoNotice | undefined {
  const { listedPrices: listed, promoAccepted: accepted } = winner;
  if (accepted === undefined || !listed) return undefined;
  const { prices, selection } = winner.quote.offer;
  const input =
    BigInt(prices.inputAtomicPerMtok) - BigInt(listed.inputAtomicPerMtok);
  const output =
    BigInt(prices.outputAtomicPerMtok) - BigInt(listed.outputAtomicPerMtok);
  const told = accepted
    ? input <= 0n && output <= 0n && input + output < 0n
    : input === 0n && output === 0n;
  return told
    ? {
        accepted,
        nodeId: winner.nodeId,
        modelId: selection.modelId,
        listed,
        live: prices,
      }
    : undefined;
}
