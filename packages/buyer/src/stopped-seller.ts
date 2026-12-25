import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { FreeSelectionFailure, selectionExhausted } from './free-execution';
import { overbilledUntil } from './overbilled-sellers';
import type { StopSets } from './session-retirement-kinds';

export class StoppedSellerError extends UnsentSellerChoiceError {
  constructor(
    nodeId: string,
    readonly until: number,
  ) {
    super(SESSION_CODES.UNAVAILABLE, nodeId);
  }
}

type Outcome = (error: unknown) => unknown;

const refusedSeller = (error: unknown) =>
  error instanceof UnsentSellerChoiceError &&
  error.code === SESSION_CODES.UNAVAILABLE
    ? error.nodeId
    : undefined;

export function stoppedSellerNotice(
  state: StopSets,
  usable: () => Promise<string[]>,
  doubtful: () => Promise<string[]> = async () => [],
) {
  const passed = new Set<string>();
  const stops = () =>
    [...passed].flatMap((nodeId) => {
      const until = overbilledUntil(state.overbilled, nodeId);
      return until === undefined || state.undelivered?.has(nodeId)
        ? []
        : [{ nodeId, until }];
    });
  const explain = async (told: unknown): Promise<never> => {
    const [open, doubts] = await Promise.all([usable(), doubtful()]).catch(
      (): string[][] => [],
    );
    const [first] = stops()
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
    passedOver: (nodeId: string) => void passed.add(nodeId),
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
              const refused = refusedSeller(told);
              if (refused !== undefined) passed.add(refused);
              const ended =
                refused !== undefined ||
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
