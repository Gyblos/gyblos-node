import { FREE_OUTPUT_TOKENS } from '@gyblos/config';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';

import type { ModelRoute } from './model-routes';

const CONTEXT_SHARE = 4;

const raised = (maxTokens: number) =>
  maxTokens === FREE_OUTPUT_TOKENS.default
    ? { maxTokens: BATCH_CHANNEL.maxOutputTokens, standardTokens: maxTokens }
    : {};

const mayPay = ({ freeOnly, offers }: ModelRoute) =>
  !freeOnly && offers?.paid !== false;

export function withPaidAnswers<
  Settings extends {
    maxTokens: number;
    models?: readonly ModelRoute[];
    freeOnlyCaller?: boolean;
  },
>(settings: Settings, paid: boolean): Settings {
  if (!paid || settings.freeOnlyCaller) return settings;
  return {
    ...settings,
    ...raised(settings.maxTokens),
    ...(settings.models && {
      models: settings.models.map((route) =>
        mayPay(route) ? { ...route, ...raised(route.maxTokens) } : route,
      ),
    }),
  };
}

export function announcedPaidAnswer(maxTokens: number, contextTokens: number) {
  const limit = Math.min(
    raised(maxTokens).maxTokens ?? maxTokens,
    BATCH_CHANNEL.maxOutputTokens,
  );
  return Math.min(
    limit,
    Math.max(
      Math.min(maxTokens, BATCH_CHANNEL.standardOutputTokens),
      Math.floor(contextTokens / CONTEXT_SHARE),
    ),
  );
}
