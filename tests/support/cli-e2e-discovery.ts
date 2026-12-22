import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { homeLayout } from '@gyblos/config/home';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { catalogDigestV2, verifyPublicV2 } from '@gyblos/protocol/public-v2';

import type { CliE2eHost } from './cli-e2e-host';
import { CLI_E2E_MODEL } from './cli-e2e-setup';
import { cliE2eUntil } from './cli-e2e-wait';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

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

export async function observeRenewedCatalog(
  host: CliE2eHost,
  buyer: Buyer,
  seller: Seller,
) {
  const { nodeId, owner } = seller.role;
  const held = await discoveredCatalog(buyer, nodeId);
  await cliE2eUntil(
    async () => {
      const listed = (
        await host.index.storage.list({
          model: CLI_E2E_MODEL,
          now: host.now(),
          limit: BUYER_DISCOVERY.pageSize,
          after: null,
        })
      ).find((row) => row.nodeId === nodeId);
      assert.ok(listed, 'the index does not list the seller');
      const trust = { owner, nodeId, now: host.now() };
      const catalog = await verifyPublicV2(
        JSON.parse(listed.catalogJson),
        trust,
      );
      assert.ok(catalog.kind === PUBLIC_RECORD_KINDS.CATALOG);
      const presence = await verifyPublicV2(JSON.parse(listed.presenceJson), {
        ...trust,
        catalog,
      });
      assert.ok(presence.kind === PUBLIC_RECORD_KINDS.PRESENCE);
      assert.notEqual(
        await catalogDigestV2(catalog),
        held,
        'the index still lists the held catalog',
      );
      const state = await buyerDiscoveryState(buyer.home.environment);
      const accepted = await state.observe({
        catalog,
        presence,
        withdrawal: null,
        badge: SELLER_BADGES.DECLARED_USAGE,
        openChannel: false,
      });
      assert.ok(accepted, 'the buyer state refused the renewed catalog');
      return true;
    },
    () => seller.current().finished()?.stderr,
    'the seller catalog renewed during the replacement',
  );
}
