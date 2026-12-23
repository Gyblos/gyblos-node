import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';

import type { CliE2eHost } from './cli-e2e-host';
import { CLI_E2E_MODEL } from './cli-e2e-setup';
import { cliE2eUntil } from './cli-e2e-wait';

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

export function cliE2eListed(
  host: CliE2eHost,
  seller: Seller,
  model: string = CLI_E2E_MODEL,
) {
  return cliE2eUntil(
    async () =>
      (
        await host.index.storage.list({
          model,
          now: host.now(),
          limit: BUYER_DISCOVERY.pageSize,
          after: null,
        })
      ).some((row) => row.nodeId === seller.role.nodeId) || undefined,
    () => seller.current().finished()?.stderr,
    'seller listed at the host clock',
  );
}
