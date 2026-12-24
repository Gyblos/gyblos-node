import { readBuyerKeyFile } from '@gyblos/node/buyer-payer';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { jsonArguments } from './cli-json';
import { createUx } from './cli-ux';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer wallet address [--json]';

export async function walletCommand(argv: readonly string[]): Promise<void> {
  const { json, args } = jsonArguments(argv);
  const ux = createUx({ json, isTTY: process.stdout.isTTY });

  const knownFlags = new Set(['--json']);
  for (const arg of args) {
    if (arg.startsWith('--') && !knownFlags.has(arg)) {
      console.error(USAGE);
      process.exitCode = EXIT.failure;
      return;
    }
  }

  const subcommand = args.find((arg) => !arg.startsWith('--'));
  if (subcommand !== 'address') {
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
