import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';

import { jsonArguments } from './cli-json';
import { createUx } from './cli-ux';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer wallet <address|create|import|export> [--json]';

export async function walletCommand(argv: readonly string[]): Promise<void> {
  const { json, args } = jsonArguments(argv);
  const ux = createUx({ json, isTTY: process.stdout.isTTY });
  const [subcommand] = args;

  if (subcommand === 'address') {
    const key = await readBuyerKeyFile(process.env);
    if (key === null) {
      console.error(ux.error('No wallet found. Run `gyblos buyer init` first.'));
      process.exitCode = EXIT.failure;
      return;
    }
    if (json) {
      process.stdout.write(`${JSON.stringify({ address: key.address })}\n`);
      return;
    }
    process.stdout.write(`${ux.title('Wallet Address')}\n`);
    process.stdout.write(`${ux.keyValue('Address', key.address)}\n`);
    process.stdout.write(
      `${ux.dim('Fund this address with USDC to use paid inference.')}\n`,
    );
    return;
  }

  console.error(USAGE);
  process.exitCode = EXIT.failure;
}
