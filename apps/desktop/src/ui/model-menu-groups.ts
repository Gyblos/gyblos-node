import { FAMILY_NAMES } from '@gyblos/protocol/model-family';

import { MODEL_SOURCE } from './constants';
import { chatModelFamily } from './model-mark';
import { modelTitle } from './model-title';
import type { ModelOption } from './model-types';

const TOKENS_PER_K = 1024;
const UNKNOWN_CONTEXT = '—';
export const OTHER_PUBLISHER = 'Other';

export type ModelMenuGroup = {
  name: string;
  offers: readonly [ModelOption, ...ModelOption[]];
  publisher: string;
  context: string;
  selected: boolean;
  choosesSeller: boolean;
};

export function publisherName(model: ModelOption) {
  const family = chatModelFamily(model);
  return family ? FAMILY_NAMES[family] : OTHER_PUBLISHER;
}

function shortTokens(tokens: number) {
  return tokens >= TOKENS_PER_K
    ? Math.round(tokens / TOKENS_PER_K) + 'K'
    : String(tokens);
}

export function contextRange(offers: readonly ModelOption[]) {
  const sizes = offers.flatMap(({ contextTokens }) =>
    contextTokens ? [contextTokens] : [],
  );
  if (!sizes.length) return UNKNOWN_CONTEXT;
  const smallest = shortTokens(Math.min(...sizes));
  const largest = shortTokens(Math.max(...sizes));
  if (smallest === largest) return largest;
  return `${largest.endsWith('K') ? smallest.replace('K', '') : smallest}–${largest}`;
}

export function groupMatches(group: ModelMenuGroup, query: string) {
  const sellers = group.offers.flatMap(({ seller }) => seller ?? []);
  return [group.name, modelTitle(group.name), group.publisher, ...sellers]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}

export function menuGroups(
  models: readonly ModelOption[],
  current: ModelOption,
  autoModels: readonly string[],
): readonly ModelMenuGroup[] {
  const offers = new Map<string, [ModelOption, ...ModelOption[]]>();
  for (const item of models) {
    const known = offers.get(item.name);
    if (known) known.push(item);
    else offers.set(item.name, [item]);
  }
  const groups = [...offers].map(([name, rows]) => ({
    name,
    offers: rows,
    publisher: publisherName(rows[0]),
    context: contextRange(rows),
    selected:
      rows.some((row) => row.id === current.id) ||
      (!!current.automatic && current.name === name),
    choosesSeller:
      rows[0].source === MODEL_SOURCE.ANNOUNCED &&
      (rows.length > 1 || autoModels.includes(name)),
  }));
  const order = [...new Set(groups.map((group) => group.publisher))];
  return groups.sort(
    (left, right) =>
      order.indexOf(left.publisher) - order.indexOf(right.publisher),
  );
}
