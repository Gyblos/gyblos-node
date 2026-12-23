import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import type { CliE2eHost } from './cli-e2e-host';
import { CLI_E2E_MODEL } from './cli-e2e-setup';
import { cliE2eUntil } from './cli-e2e-wait';

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

export async function cliE2eIsListed(
  host: CliE2eHost,
  seller: Seller,
  model: string = CLI_E2E_MODEL,
) {
  const rows = await host.index.storage.list({
    model,
    now: host.now(),
    limit: BUYER_DISCOVERY.pageSize,
    after: null,
  });
  return rows.some((row) => row.nodeId === seller.role.nodeId);
}

export function cliE2eListed(
  host: CliE2eHost,
  seller: Seller,
  model: string = CLI_E2E_MODEL,
) {
  return cliE2eUntil(
    async () => (await cliE2eIsListed(host, seller, model)) || undefined,
    () => seller.current().finished()?.stderr,
    'seller listed at the host clock',
  );
}

export function cliE2eAnySeller(host: CliE2eHost) {
  return (config: BuyerSelectionConfig) => {
    delete config.pinnedNodeId;
    config.sellers = [];
    config.discovery = {
      baseUrl: host.index.baseUrl,
      maxPages: BUYER_DISCOVERY.maxPages,
      open: true,
      paidAuto: true,
    };
  };
}
