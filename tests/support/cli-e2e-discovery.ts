import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { homeLayout } from '@gyblos/config/home';

import type { CliE2eHost } from './cli-e2e-host';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export async function discoveredCatalog(buyer: Buyer, nodeId: string) {
  const path = join(
    homeLayout(buyer.home.environment).roles.buyer,
    BUYER_DISCOVERY.stateFile,
  );
  const state: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    typeof state !== 'object' ||
    state === null ||
    !('rows' in state) ||
    !Array.isArray(state.rows)
  )
    throw new Error('Invalid buyer discovery state.');
  const rows: unknown[] = state.rows;
  const row = rows.find(
    (entry): entry is { nodeId: string; catalogDigest: string } =>
      typeof entry === 'object' &&
      entry !== null &&
      'nodeId' in entry &&
      entry.nodeId === nodeId &&
      'catalogDigest' in entry &&
      typeof entry.catalogDigest === 'string',
  );
  return row?.catalogDigest;
}
