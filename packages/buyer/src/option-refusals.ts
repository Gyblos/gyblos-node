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

import type { FreeBuyerDependencies } from './free-execution';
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
interface Asked {
  nodeId: string;
  quote: SignedOfferV2;
}
export interface OptionRefusals extends ReturnType<
  typeof createOptionRefusals
> {
  blame?(asked: Asked, names: readonly RequestOption[]): void;
  confirm?(): void;
}

function questionRefusals(
  shared: OptionRefusals = createOptionRefusals(),
  now: () => number = Date.now,
): OptionRefusals {
  const own = createOptionRefusals();
  const blamed = new Map<string, () => void>();
  return {
    add: shared.add,
    refused: (...asked) => {
      const known = [...shared.refused(...asked), ...own.refused(...asked)];
      return asked[2].filter((name) => known.includes(name));
    },
    blame({ nodeId, quote }, names) {
      const { selection } = quote.offer;
      const refusal = [nodeId, selection, names, now()] as const;
      own.add(...refusal);
      blamed.set(nodeId, () => shared.add(...refusal));
    },
    confirm() {
      for (const remember of blamed.values()) remember();
      blamed.clear();
    },
  };
}

export const questionDependencies = (shared: FreeBuyerDependencies) => {
  const optionRefusals = questionRefusals(
    shared.optionRefusals,
    shared.receiptNow,
  );
  return {
    ...shared,
    optionRefusals,
    select: (excluded, signal, needs) =>
      shared.select(excluded, signal, { ...needs, optionRefusals }),
  } satisfies FreeBuyerDependencies;
};
export const questionContext = <
  T extends { dependencies: FreeBuyerDependencies },
>(
  context: T,
) => ({ ...context, dependencies: questionDependencies(context.dependencies) });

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

export function freeRefusal(
  { optionRefusals, resendAfterSend }: FreeBuyerDependencies,
  input: OptionInput,
  asked: Asked,
  { input: sent }: { input: FreeExecutionBuildInput },
  error: unknown,
) {
  const refused = freeOptionsRefused(error, input, sent);
  if (!refused) return undefined;
  optionRefusals?.blame?.(asked, refused.names);
  if (!refused.droppable) return {};
  if (!resendAfterSend) optionRefusals?.confirm?.();
  return { askAgain: asked.nodeId };
}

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
    const answer = await run(
      onDelta &&
        (async (...delta) => {
          shown = true;
          await onDelta(...delta);
        }),
    );
    refusals?.confirm?.();
    return answer;
  } catch (error) {
    if (
      !sent.options ||
      !(error instanceof DeclinedChannelRequest) ||
      error.nodeId !== asked.nodeId ||
      error.code !== PAID_EXECUTION_CODES.UNSUPPORTED
    )
      throw error;
    const { names, droppable } = refusedFirst(input, sent);
    refusals?.blame?.(asked, names);
    throw shown ? error : new RefusedOptionsError(asked.nodeId, droppable);
  }
}
