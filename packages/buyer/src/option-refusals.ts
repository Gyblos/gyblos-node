import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import {
  FREE_EXECUTION_CODES,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type {
  ModelSelection,
  SignedOfferV2,
} from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { requestedOptions } from '@gyblos/protocol/request-options';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { createLongAnswerRefusals } from './long-answer';
import type { OptionInput } from './option-needs';
import type { BuyerSelectionConfig } from './selection-config';

export function createOptionRefusals() {
  const refusals = createLongAnswerRefusals();
  const key = (
    nodeId: string,
    { modelId, variant, quantization }: ModelSelection,
    name: RequestOption,
  ) => JSON.stringify([nodeId, modelId, variant, quantization, name]);
  return {
    refused: (
      nodeId: string,
      selection: ModelSelection,
      names: readonly RequestOption[],
      now: number,
    ) =>
      names.filter((name) => refusals.has(key(nodeId, selection, name), now)),
    add(
      nodeId: string,
      selection: ModelSelection,
      names: readonly RequestOption[],
      now: number,
    ) {
      for (const name of names) refusals.add(key(nodeId, selection, name), now);
    },
  };
}
export type OptionRefusals = ReturnType<typeof createOptionRefusals>;

export const appliesEvery = (
  {
    optionNeeds,
    selection,
  }: Pick<BuyerSelectionConfig['request'], 'optionNeeds' | 'selection'>,
  now: () => number,
  refusals?: OptionRefusals,
) =>
  optionNeeds &&
  (({ nodeId }: { nodeId: string }) =>
    !refusals?.refused(nodeId, selection, optionNeeds.wanted, now()).length);

interface Asked {
  nodeId: string;
  quote: SignedOfferV2;
}
export const rememberOptions =
  (refusals: OptionRefusals, now: () => number) =>
  ({ nodeId, quote }: Asked, names: readonly RequestOption[]) =>
    refusals.add(nodeId, quote.offer.selection, names, now());

function refusedFirst(
  { preferred = [] }: OptionInput,
  sent: FreeExecutionBuildInput,
) {
  const names = requestedOptions(sent);
  const optional = names.filter((name) => preferred.includes(name));
  const droppable = optional.length > 0;
  return { names: droppable ? optional : names, droppable };
}

export const freeOptionsRefused = (
  error: unknown,
  input: OptionInput,
  sent: FreeExecutionBuildInput,
) =>
  sent.options &&
  error instanceof FreeClientError &&
  error.remote &&
  error.code === FREE_EXECUTION_CODES.UNSUPPORTED
    ? refusedFirst(input, sent)
    : undefined;

export class RefusedOptionsError extends DeclinedChannelRequest {
  constructor(
    nodeId: string,
    readonly droppable: boolean,
  ) {
    super(nodeId, PAID_EXECUTION_CODES.UNSUPPORTED);
  }
}

type Emit = (
  text: string,
  digest?: string,
  reasoning?: boolean,
) => Promise<void>;
export async function paidOptions<T>(
  refusals: OptionRefusals | undefined,
  asked: Asked,
  input: OptionInput,
  sent: FreeExecutionBuildInput,
  onDelta: Emit | undefined,
  run: (onDelta: Emit | undefined) => Promise<T>,
): Promise<T> {
  let shown = false;
  try {
    return await run(
      onDelta &&
        (async (...delta) => {
          shown = true;
          await onDelta(...delta);
        }),
    );
  } catch (error) {
    if (
      !sent.options ||
      !(error instanceof DeclinedChannelRequest) ||
      error.nodeId !== asked.nodeId ||
      error.code !== PAID_EXECUTION_CODES.UNSUPPORTED
    )
      throw error;
    const { names, droppable } = refusedFirst(input, sent);
    refusals?.add(asked.nodeId, asked.quote.offer.selection, names, Date.now());
    throw shown ? error : new RefusedOptionsError(asked.nodeId, droppable);
  }
}
