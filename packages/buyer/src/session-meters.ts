import { matchesPinnedTokenizerMetering } from '@gyblos/core/session-input';
import { ensureModelTokenizer, modelTokenizer } from '@gyblos/node/artifacts';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { batchFail } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import type {
  ChatTokenizer,
  MeterFor,
  RecountTokenizer,
} from '@gyblos/protocol/engine';
import { pinnedTokenizer, usesPinnedTokenizer } from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { FREE_BUYER_STARTUP } from './constants';
import { refuse } from './free-startup';
import { unsentSessionPreflight } from './session-errors';

export interface MeterStartupOptions {
  preparePaidTokenizer?: boolean;
  meter?: (modelId: string) => Promise<ChatTokenizer>;
}

async function tokenizer(
  modelId: string = MODEL_IDS.QWEN3_0_6B,
): Promise<RecountTokenizer> {
  try {
    return await modelTokenizer(process.env, modelId);
  } catch {
    return refuse(FREE_BUYER_STARTUP.TOKENIZER);
  }
}

function supportsChat(meter: RecountTokenizer): meter is ChatTokenizer {
  return 'chat' in meter && typeof meter.chat === 'function';
}

function missingMeter(): ChatTokenizer {
  const missing = () => batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  return { input: missing, chat: missing, count: missing };
}

export type MeterLoader = (modelId: string) => Promise<ChatTokenizer>;
export interface SessionMeter {
  (modelId?: string): Promise<ChatTokenizer>;
  meterFor: MeterFor;
}

function meterKey(modelId: string) {
  return pinnedTokenizer(modelId)?.meteringProfile ?? modelId;
}

export function sessionMeter(
  maxAtomic: string,
  options: MeterStartupOptions,
  defaultModelId: string | (() => string) = MODEL_IDS.QWEN3_0_6B,
): SessionMeter {
  const defaultModel =
    typeof defaultModelId === 'function'
      ? defaultModelId
      : () => defaultModelId;
  const load =
    options.meter ??
    ((modelId: string) =>
      options.preparePaidTokenizer
        ? ensureModelTokenizer(process.env, modelId)
        : tokenizer(modelId));
  const ready = new Map<string, Promise<ChatTokenizer>>();
  const resolved = new Map<string, ChatTokenizer>();
  const get = (modelId?: string) => {
    const selected = modelId ?? defaultModel();
    const key = meterKey(selected);
    const cached = ready.get(key);
    if (cached) return cached;
    const loading = Promise.resolve()
      .then(() => load(selected))
      .catch(() => {
        throw new PaidBuyerError(PAID_BUYER_CODES.TOKENIZER);
      })
      .then((meter) => {
        if (!supportsChat(meter))
          return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
        resolved.set(key, meter);
        return meter;
      })
      .catch((error: unknown) => {
        if (ready.get(key) === loading) ready.delete(key);
        throw error;
      });
    ready.set(key, loading);
    return loading;
  };
  if (
    options.preparePaidTokenizer &&
    maxAtomic !== '0' &&
    usesPinnedTokenizer(defaultModel())
  )
    void get().catch(() => {});
  return Object.assign(get, {
    meterFor: (modelId: string, mode: ControlMeteringMode) => {
      if (!matchesPinnedTokenizerMetering(mode, modelId))
        batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      if (mode === CONTROL_METERING_MODES.DECLARED) return missingMeter();
      const meter = resolved.get(meterKey(modelId));
      if (!meter) batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      return meter;
    },
  });
}

export async function prepareChosenMeter(
  load: MeterLoader,
  signal: AbortSignal,
  modelId: string = MODEL_IDS.QWEN3_0_6B,
) {
  signal.throwIfAborted();
  if (!usesPinnedTokenizer(modelId)) return undefined;
  return unsentSessionPreflight(load(modelId), signal);
}
