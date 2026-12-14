import { isMain } from '@gyblos/runtime';

import { installCliE2eHooks } from './cli-e2e-child';
import { CLI_E2E_ENV } from './cli-e2e-constants';

async function main() {
  installCliE2eHooks();
  const { startBuyer } = await import('@gyblos/buyer/buyer-startup');
  const { main: buyerStart } = await import('@gyblos/node-app/buyer-free-main');
  const { paidAcceptanceMeter } = await import('./paid-acceptance-engine');
  await buyerStart(
    (options) =>
      startBuyer({
        ...options,
        desktopChosenPrices:
          process.env[CLI_E2E_ENV.desktopChosenPrices] === '1',
        meter: async () => paidAcceptanceMeter,
      }),
    process.argv.slice(4),
  );
}

if (isMain(import.meta.url, process.argv[1])) await main();
