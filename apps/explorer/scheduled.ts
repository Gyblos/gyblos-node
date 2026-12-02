import { mainnetOpen, refreshedNetworks } from './lib/config';
import { NETWORK } from './lib/constants';
import { refreshDiscovery, type DiscoveryKv } from './lib/discovery-snapshot';

interface Bindings {
  DISCOVERY: DiscoveryKv;
  [NETWORK.mainnetVariable]?: string;
}
interface Waiter {
  waitUntil(promise: Promise<unknown>): void;
}

export function scheduled(_event: unknown, bindings: Bindings, ctx: Waiter) {
  for (const network of refreshedNetworks(
    mainnetOpen(bindings[NETWORK.mainnetVariable]),
  ))
    ctx.waitUntil(
      refreshDiscovery(bindings.DISCOVERY, Date.now, network).then(
        (problems) => {
          if (problems.length)
            console.error(
              `discovery run problems (${network.id}): ${problems.join(', ')}`,
            );
        },
        () => {
          console.error(`discovery run failed (${network.id}): nothing stored`);
        },
      ),
    );
}
