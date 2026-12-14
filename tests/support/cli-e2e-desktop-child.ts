import { isMain } from '@gyblos/runtime';

import { installCliE2eHooks } from './cli-e2e-child';
import { paidAcceptanceMeter } from './paid-acceptance-engine';

async function main() {
  installCliE2eHooks();
  const { startBuyer } = await import('@gyblos/buyer/buyer-startup');
  const { main: buyerStart } = await import('@gyblos/node-app/buyer-free-main');
  await buyerStart(
    (options) =>
      startBuyer({
        ...options,
        desktopChosenPrices: true,
        meter: async () => paidAcceptanceMeter,
      }),
    process.argv.slice(4),
  );
}

if (isMain(import.meta.url, process.argv[1])) await main();
