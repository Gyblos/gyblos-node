import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { FreeSelectionFailure } from './free-execution';
import { overbilledUntil } from './overbilled-sellers';
import { selectionExhausted } from './quote-selection';
import type { StopSets } from './session-retirement-kinds';

export class StoppedSellerError extends UnsentSellerChoiceError {
  constructor(
    nodeId: string,
    readonly until: number,
  ) {
    super(SESSION_CODES.UNAVAILABLE, nodeId);
  }
}

export interface OpenChannel {
  nodeId: string;
  leftAtomic: bigint;
  expiresAt: number;
}
export type UsableSellers = (
  covers?: (channel: OpenChannel) => boolean,
) => Promise<string[]>;

type Outcome = (error: unknown) => unknown;

const refusedSeller = (error: unknown) =>
  error instanceof UnsentSellerChoiceError &&
  error.code === SESSION_CODES.UNAVAILABLE;

export function stoppedSellerNotice(
  state: StopSets,
  usable: UsableSellers,
  doubtful: () => Promise<string[]> = async () => [],
) {
  const passed = new Map<string, bigint>();
  const stops = () =>
    [...passed].flatMap(([nodeId, maxAtomic]) => {
      const until = overbilledUntil(state.overbilled, nodeId);
      return until === undefined || state.undelivered?.has(nodeId)
        ? []
        : [{ nodeId, maxAtomic, until }];
    });
  const explain = async (told: unknown): Promise<never> => {
    const stopped = stops();
    const covers = ({ nodeId, leftAtomic, expiresAt }: OpenChannel) =>
      stopped.some(
        (stop) =>
          stop.nodeId === nodeId &&
          leftAtomic >= stop.maxAtomic &&
          expiresAt > stop.until,
      );
    const [open, doubts] = await Promise.all([
      usable(covers),
      doubtful(),
    ]).catch((): string[][] => []);
    const [first] = stopped
      .filter(
        ({ nodeId }) => open?.includes(nodeId) && !doubts?.includes(nodeId),
      )
      .sort((one, other) => one.until - other.until);
    const sooner =
      told instanceof FreeSelectionFailure ? told.retryAt : undefined;
    if (!first || (sooner !== undefined && sooner <= first.until)) throw told;
    throw new StoppedSellerError(first.nodeId, first.until);
  };
  return {
    passedOver: ({ nodeId, quote }: BuyerQuoteWinner) =>
      void passed.set(nodeId, BigInt(quote.offer.maxAtomic)),
    telling<Long extends { fail(map: Outcome): (error: unknown) => never }>(
      long: Long,
    ) {
      return {
        ...long,
        fail(map: Outcome) {
          const rest = long.fail(map);
          return (error: unknown): never | Promise<never> => {
            try {
              return rest(error);
            } catch (told) {
              const ended =
                refusedSeller(told) ||
                told instanceof FreeSelectionFailure ||
                selectionExhausted(told);
              if (!ended || stops().length === 0) throw told;
              return explain(told);
            }
          };
        },
      };
    },
  };
}
