import { parseArgs } from 'node:util';

import { BUYER_WALLET_COMMANDS } from '@gyblos/buyer/command-constants';
import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { createUx } from './cli-ux';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer wallet address [--json]';

function parseWalletArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: { json: { type: 'boolean', default: false } },
      allowPositionals: true,
    });
  } catch {
    return undefined;
  }
}

export async function walletCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseWalletArgs(argv);
  if (parsed === undefined) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }
  const json = parsed.values.json === true;
  const ux = createUx({ json, isTTY: process.stdout.isTTY });
  const [subcommand, ...rest] = parsed.positionals;
  if (subcommand !== BUYER_WALLET_COMMANDS.ADDRESS || rest.length > 0) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  let role;
  try {
    role = await loadRole(P2P_ROLES.BUYER, process.env);
  } catch {
    console.error(
      ux.error('No buyer setup found. Run `gyblos buyer init` first.'),
    );
    process.exitCode = EXIT.failure;
    return;
  }

  if (role.role !== P2P_ROLES.BUYER) {
    console.error(ux.error('This home is not a buyer role.'));
    process.exitCode = EXIT.failure;
    return;
  }

  const key = await readBuyerKeyFile(process.env);
  if (key === null) {
    console.error(ux.error('No wallet found. Run `gyblos buyer init` first.'));
    process.exitCode = EXIT.failure;
    return;
  }

  try {
    if (key.address !== role.buyer) {
      console.error(
        ux.error(
          'Wallet key does not match the buyer role. Run `gyblos buyer doctor`.',
        ),
      );
      process.exitCode = EXIT.failure;
      return;
    }

    if (json) {
      process.stdout.write(`${JSON.stringify({ address: role.buyer })}\n`);
      return;
    }
    process.stdout.write(`${ux.title('Wallet Address')}\n`);
    process.stdout.write(`${ux.keyValue('Address', role.buyer)}\n`);
    void copyToClipboard(role.buyer).then((copied) => {
      if (copied)
        process.stdout.write(ux.dim('(address copied to clipboard)\n'));
    });
  } finally {
    key.bytes.fill(0);
  }
}
