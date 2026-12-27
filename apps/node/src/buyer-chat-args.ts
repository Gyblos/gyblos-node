import { parseArgs } from 'node:util';

import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { listingFlags, validListingFlags } from './buyer-listing-options';

function readArgs(argv: readonly string[] | undefined) {
  try {
    return parseArgs({
      args: [...(argv ?? [])],
      options: {
        seller: { type: 'string' },
        reasoning: { type: 'string' },
        'no-auto-channel': { type: 'boolean', default: false },
        ...listingFlags,
        json: { type: 'boolean', default: false },
        timing: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch {
    return undefined;
  }
}

export function parseChatArgs(argv: readonly string[] | undefined) {
  const parsed = readArgs(argv);
  if (!parsed || !validListingFlags(parsed.values)) return undefined;
  const wanted = parsed.values.reasoning;
  const reasoning = Object.values(REASONING_LEVELS).find(
    (level) => level === wanted,
  );
  return wanted !== undefined && !reasoning
    ? undefined
    : { values: { ...parsed.values, reasoning } };
}
