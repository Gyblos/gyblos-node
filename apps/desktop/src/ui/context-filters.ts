import { CONTEXT_FILTER } from './constants';

const MIB = CONTEXT_FILTER.KIB * CONTEXT_FILTER.KIB;

function threshold(tokens: number) {
  const unit = tokens >= MIB ? MIB : CONTEXT_FILTER.KIB;
  const count = Math.floor(tokens / unit);
  return {
    label: `${count}${unit === MIB ? 'M' : 'K'}+`,
    tokens: count * unit,
  };
}

export function contextFilters(contexts: readonly (number | undefined)[]) {
  const options = new Map<string, number>();
  for (const tokens of contexts)
    if (tokens !== undefined && tokens >= CONTEXT_FILTER.KIB) {
      const option = threshold(tokens);
      options.set(option.label, option.tokens);
    }
  return [
    { label: CONTEXT_FILTER.ANY, tokens: 0 },
    ...[...options]
      .map(([label, tokens]) => ({ label, tokens }))
      .sort((left, right) => left.tokens - right.tokens),
  ];
}
