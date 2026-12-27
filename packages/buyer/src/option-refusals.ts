import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import {
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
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

import type { BrokenJsonSellers } from './broken-json-sellers';
import type { FreeBuyerDependencies } from './free-execution';
import { createLongAnswerRefusals } from './long-answer';
import type { OptionInput } from './option-needs';
import type { BuyerSelectionConfig } from './selection-config';

const JSON_FORMATS: readonly RequestOption[] = [
  REQUEST_OPTIONS.JSON_OBJECT,
  REQUEST_OPTIONS.JSON_SCHEMA,
];

function refusalMemory(brokenJson?: Pick<BrokenJsonSellers, 'has'>) {
  const refusals = createLongAnswerRefusals();
  const key = (
    nodeId: string,
    { modelId, variant, quantization }: ModelSelection,
    name: RequestOption,
  ) => JSON.stringify([nodeId, modelId, variant, quantization, name]);
  return {
    has: (
      nodeId: string,
      selection: ModelSelection,
      names: readonly RequestOption[],
      now: number,
    ) =>
      names.filter(
        (name) =>
          refusals.has(key(nodeId, selection, name), now) ||
          (JSON_FORMATS.includes(name) && brokenJson?.has(nodeId)),
      ),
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
export function createOptionRefusals(
  brokenJson?: Pick<BrokenJsonSellers, 'has'>,
) {
  const certain = refusalMemory(brokenJson);
  const doubtful = refusalMemory();
  const late = refusalMemory();
  return {
    refused: certain.has,
    add: certain.add,
    doubted: doubtful.has,
    doubt: doubtful.add,
    deferred: late.has,
    defer: late.add,
  };
}
interface Asked {
  nodeId: string;
  quote: SignedOfferV2;
}
interface Blamed {
  names: readonly RequestOption[];
  needed: readonly RequestOption[];
  droppable: boolean;
}
export interface OptionRefusals extends ReturnType<
  typeof createOptionRefusals
> {
  dropped?: ReadonlySet<RequestOption>;
  blame?(asked: Asked, refused: Blamed): void;
  confirm?(): void;
}

function questionRefusals(
  shared: OptionRefusals = createOptionRefusals(),
  now: () => number = Date.now,
): OptionRefusals {
  const own = createOptionRefusals();
  const blamed = new Map<string, () => void>();
  const optional = new Map<RequestOption, string>();
  const dropped = new Set<RequestOption>();
  return {
    ...shared,
    dropped,
    refused: (...asked) => {
      const known = [
        ...shared.refused(...asked),
        ...own.refused(...asked),
        ...dropped,
      ];
      return asked[2].filter((name) => known.includes(name));
    },
    blame({ nodeId, quote }, { names, needed, droppable }) {
      const { selection } = quote.offer;
      const refusal = [nodeId, selection, names, now()] as const;
      own.add(...refusal);
      shared.defer(nodeId, selection, needed, now());
      if (droppable)
        for (const name of names) {
          if (needed.length || (optional.get(name) ?? nodeId) !== nodeId)
            dropped.add(name);
          optional.set(name, nodeId);
        }
      blamed.set(nodeId, () => shared.doubt(...refusal));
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
  (({ nodeId }: { nodeId: string }) => {
    const names = optionNeeds.wanted.filter(
      (name) => !refusals?.dropped?.has(name),
    );
    const asked = [nodeId, selection, names, now()] as const;
    return ![refusals?.refused, refusals?.doubted, refusals?.deferred].some(
      (known) => known?.(...asked).length,
    );
  });

function refusedFirst(
  { preferred = [] }: OptionInput,
  sent: FreeExecutionBuildInput,
): Blamed {
  const all = requestedOptions(sent);
  const optional = all.filter((name) => preferred.includes(name));
  const needed = all.filter((name) => !preferred.includes(name));
  const droppable = optional.length > 0;
  return { names: droppable ? optional : needed, needed, droppable };
}

const freeOptionsRefused = (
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
  {
    optionRefusals,
    resendAfterSend,
  }: Pick<FreeBuyerDependencies, 'optionRefusals' | 'resendAfterSend'>,
  input: OptionInput,
  asked: Asked,
  { input: sent }: { input: FreeExecutionBuildInput },
  error: unknown,
) {
  const refused = freeOptionsRefused(error, input, sent);
  if (!refused) return undefined;
  optionRefusals?.blame?.(asked, refused);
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
    const refused = refusedFirst(input, sent);
    refusals?.blame?.(asked, refused);
    throw shown
      ? error
      : new RefusedOptionsError(asked.nodeId, refused.droppable);
  }
}
