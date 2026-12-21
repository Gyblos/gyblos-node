import { parseArgs } from 'node:util';

import { HOME_ENVIRONMENT } from '@gyblos/config';
import { sellerProbeLayout } from '@gyblos/config/home-seller-probe';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { isMain } from '@gyblos/runtime';

import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SELLER_PROBE_COMMANDS,
  SellerProbeError,
} from './constants';

const OPTIONS = {
  once: { type: 'boolean' },
  network: { type: 'string' },
} as const;

const usage = () => new SellerProbeError(SELLER_PROBE_CODES.USAGE);

function parseArguments(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch {
    throw usage();
  }
}

async function run(argv: string[]): Promise<object> {
  const { positionals, values } = parseArguments(argv);
  const layout = sellerProbeLayout(process.env);
  if (
    positionals.length === 1 &&
    positionals[0] === SELLER_PROBE_COMMANDS.INIT &&
    !values.once
  ) {
    const network = Object.values(SOLANA_NETWORKS).find(
      (name) => name === values.network,
    );
    if (!network) throw usage();
    process.env[HOME_ENVIRONMENT.product] = layout.root;
    const { initProbe } = await import('./setup');
    return { ok: true, ...(await initProbe(network)) };
  }
  if (positionals.length > 0 || !values.once || values.network !== undefined)
    throw usage();
  process.env[HOME_ENVIRONMENT.product] = layout.root;
  const { probeOnce } = await import('./probe');
  const signal = AbortSignal.timeout(SELLER_PROBE.runMs);
  return { ok: true, ...(await probeOnce(layout.question, signal)) };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    console.log(JSON.stringify(await run(argv)));
    return 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        ok: false,
        code:
          error instanceof SellerProbeError
            ? error.code
            : SELLER_PROBE_CODES.INTERNAL,
      }),
    );
    return 1;
  }
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main();
