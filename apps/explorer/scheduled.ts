import { NETWORK } from './lib/constants';
import { refreshDiscovery, type DiscoveryKv } from './lib/discovery-snapshot';
import { mainnetOpen, refreshedNetworks } from './lib/network';

interface Bindings {
  DISCOVERY: DiscoveryKv;
  [NETWORK.mainnetVariable]?: string;
}
interface Waiter {
  waitUntil(promise: Promise<unknown>): void;
}

async function refreshNetworks(kv: DiscoveryKv, open: boolean) {
  for (const network of refreshedNetworks(open))
    await refreshDiscovery(kv, Date.now, network).then(
      (problems) => {
        if (problems.length)
          console.error(
            `discovery run problems (${network.id}): ${problems.join(', ')}`,
          );
      },
      () => {
        console.error(`discovery run failed (${network.id}): nothing stored`);
      },
    );
}

export function scheduled(_event: unknown, bindings: Bindings, ctx: Waiter) {
  ctx.waitUntil(
    refreshNetworks(
      bindings.DISCOVERY,
      mainnetOpen(bindings[NETWORK.mainnetVariable]),
    ),
  );
}
